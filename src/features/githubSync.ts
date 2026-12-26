import * as vscode from "vscode";

import { removeTodo } from "./editing";
import { applyLineEdits, type LineEdit } from "./githubLink";
import { configuredProject } from "./githubProject";
import { apiModeFor, clientFor, describeError, projectFor, quietClientFor } from "./githubSession";

import type { GitContext } from "../git/gitContext";
import { logError, logInfo } from "../logger";
import { rewriteMetadata } from "../syntax/metadata";
import { isClosedStatus, statusConfigFrom, statusOf, writeStatus, type StatusConfig } from "../syntax/status";
import type { TodoMatch } from "../types";
import { parseRepositorySetting, pickGitHubRepo, repoLabel, type GitHubRepo } from "../utils/github";
import { GitHubApiError, type GitHubClient, type ProjectDueField, type RemoteIssue } from "../utils/githubApi";
import { looksLikeLogin } from "../utils/issueDraft";
import { issueKey, linkedIssueNumber, planSync, type SyncRecord, type SyncSide } from "../utils/issueSync";

/**
 * Two-way sync between TODOs that carry an issue number and their GitHub
 * issues: open/closed (`~done` closes the issue, leaving it reopens it, and an
 * issue closed or reopened on GitHub sets the TODO's status), the owner with
 * the first assignee, and the due date with the project's date field. Only in `api` mode, and
 * only on a save, when the window gets focus (at most once a minute) or from
 * **Sync GitHub Issue Status**.
 */

export interface IssueSyncDeps {
  all: () => readonly TodoMatch[];
  git: GitContext;
  memento: vscode.Memento;
  /** Called when the status shown for a TODO changed without a file edit. */
  onDidChangeOverlay: () => void;
}

export interface IssueSync extends vscode.Disposable {
  /** Runs a sync. Silent runs never ask for a sign-in and show no messages. */
  sync: (options?: { silent?: boolean; only?: readonly TodoMatch[] }) => Promise<void>;
  /** The status shown for a TODO, with a status from GitHub that was not written to the file. */
  statusOf: (match: TodoMatch) => string | undefined;
  /** **Remove TODOs Whose Issues Are Closed…**: picks, confirms and removes. */
  removeClosed: () => Promise<void>;
  /** The GitHub repository of a TODO's workspace folder. */
  repoOf: (match: TodoMatch) => Promise<GitHubRepo | undefined>;
  /** The issue a TODO carries and the repository of its workspace folder. */
  linkedIssue: (match: TodoMatch) => Promise<{ repo: GitHubRepo; number: number } | undefined>;
}

interface RepoState {
  since?: string;
  etag?: string;
}

interface StoredState {
  records: Record<string, SyncRecord>;
  repos: Record<string, RepoState>;
}

interface Link {
  match: TodoMatch;
  number: number;
}

interface Summary {
  closed: number;
  reopened: number;
  updated: number;
  asked: (Link & { key: string })[];
}

const STATE_KEY = "todoforge.github.sync.v1";
const FOCUS_INTERVAL_MS = 60_000;
/** Keeps one sync small: a workspace with more linked TODOs syncs the first 300. */
const MAX_LINKED = 300;

const folderOf = (match: TodoMatch): vscode.Uri | undefined => (match.workspaceFolder ? vscode.Uri.file(match.workspaceFolder) : undefined);

export const statusConfigFor = (folder: vscode.Uri | undefined): StatusConfig => {
  const config = vscode.workspace.getConfiguration("todoforge", folder);
  return statusConfigFrom(config.get("github.statusMode"), config.get("github.statusTag"));
};

const localSide = (match: TodoMatch, closed: boolean): SyncSide => ({ closed, owner: match.meta?.owner, due: match.meta?.due });

/** The tag as written on the line now; a tag-mode status change may have renamed it. */
const currentTag = (line: string, match: TodoMatch): string => /^[^\s(:]+/.exec(line.slice(match.column))?.[0] ?? match.tag;

export const autoSyncOn = (): boolean => vscode.workspace.getConfiguration("todoforge").get<boolean>("github.autoSync") !== false;

export const createIssueSync = (deps: IssueSyncDeps): IssueSync => {
  const stored = deps.memento.get<StoredState>(STATE_KEY);
  const state: StoredState = { records: { ...(stored?.records ?? {}) }, repos: { ...(stored?.repos ?? {}) } };
  /** Status from GitHub that was not written to the file; dropped once the file's own status changes. */
  const overlay = new Map<string, { status: string; base: string | undefined }>();
  const repos = new Map<string, Promise<GitHubRepo | undefined>>();
  const resolved = new Map<string, GitHubRepo | undefined>();
  const statusBar = vscode.window.createStatusBarItem("todoforge.githubSync", vscode.StatusBarAlignment.Left, 0);
  statusBar.name = vscode.l10n.t("TodoForge GitHub sync");
  let pausedUntil = 0;
  let lastFocusSync = 0;
  let running: Promise<void> | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingSave = new Set<string>();

  const persist = (): void => {
    void deps.memento.update(STATE_KEY, state);
  };

  /** The folder's repository: the setting, else its GitHub remote. Looked up once per folder. */
  const repoForFolder = (match: TodoMatch): Promise<GitHubRepo | undefined> => {
    const folder = match.workspaceFolder ?? "";
    let pending = repos.get(folder);
    if (!pending) {
      pending = (async () => {
        const configured = (vscode.workspace.getConfiguration("todoforge", folderOf(match)).get<string>("github.repository") ?? "").trim();
        let repo: GitHubRepo | undefined;
        if (configured) {
          repo = parseRepositorySetting(configured);
        } else {
          try {
            const facts = await deps.git.issueFacts([match]);
            repo = pickGitHubRepo(facts.get(match.id)?.remotes ?? []);
          } catch (error) {
            logError("Reading git remotes for issue sync failed", error);
          }
        }
        resolved.set(folder, repo);
        return repo;
      })();
      repos.set(folder, pending);
    }
    return pending;
  };

  const keyFor = (repo: GitHubRepo, number: number): string => issueKey(repoLabel(repo), number);

  const shownStatus = (match: TodoMatch, config: StatusConfig, key: string | undefined): string | undefined => {
    const own = statusOf(match, config);
    const extra = key ? overlay.get(key) : undefined;
    return extra && extra.base === own ? extra.status : own;
  };

  const showPaused = (): void => {
    statusBar.text = `$(clock) ${vscode.l10n.t("GitHub limit")}`;
    statusBar.tooltip = vscode.l10n.t(
      "GitHub's request limit was reached. TodoForge waits until {0} before it syncs issues again.",
      new Date(pausedUntil).toLocaleTimeString(),
    );
    statusBar.show();
    setTimeout(() => {
      if (Date.now() >= pausedUntil) {
        statusBar.hide();
      }
    }, Math.max(1000, pausedUntil - Date.now()) + 1000);
  };

  /**
   * Issue states for the linked numbers. After the first run only issues that
   * changed since the last one are read; an unchanged repository costs one
   * conditional request that GitHub answers with 304.
   */
  const remoteFor = async (
    client: GitHubClient,
    repo: GitHubRepo,
    numbers: number[],
    project: ProjectDueField | undefined,
    full: boolean,
  ): Promise<Map<number, RemoteIssue>> => {
    const repoKey = repoLabel(repo).toLowerCase();
    const repoState = state.repos[repoKey] ?? {};
    const started = new Date(Date.now() - 5000).toISOString();
    const unknown = numbers.filter((number) => !state.records[keyFor(repo, number)]);
    const wanted = new Set<number>(full || !repoState.since ? numbers : unknown);
    if (!full && repoState.since) {
      const changed = await client.changedSince(repoState.since, repoState.etag);
      if (!changed.notModified) {
        for (const issue of changed.issues) {
          wanted.add(issue.number);
        }
        // Keep `since` while nothing changes, so GitHub can answer 304 to the same address.
        state.repos[repoKey] = changed.issues.length > 0 ? { since: started } : { since: repoState.since, etag: changed.etag };
      }
    } else {
      state.repos[repoKey] = { since: started };
    }
    const asked = [...wanted].filter((number) => numbers.includes(number));
    const fetched = asked.length > 0 ? await client.issueStates(asked, project) : new Map<number, RemoteIssue>();
    const result = new Map<number, RemoteIssue>();
    for (const number of numbers) {
      const issue = fetched.get(number);
      if (issue) {
        result.set(number, issue);
        continue;
      }
      if (asked.includes(number)) {
        // A pull request or a missing number: leave this TODO alone.
        continue;
      }
      const record = state.records[keyFor(repo, number)];
      if (record) {
        // Unchanged since the last sync: GitHub still looks like the record.
        result.set(number, {
          number,
          closed: record.remote.closed,
          updatedAt: "",
          assignees: record.remote.owner ? [record.remote.owner] : [],
          due: record.remote.due,
        });
      }
    }
    return result;
  };

  const syncRepo = async (repo: GitHubRepo, links: Link[], silent: boolean, full: boolean, summary: Summary, client: GitHubClient): Promise<void> => {
    const first = links[0]?.match;
    if (!first) {
      return;
    }
    const folder = folderOf(first);
    const config = statusConfigFor(folder);
    const writeToFile = vscode.workspace.getConfiguration("todoforge", folder).get<boolean>("github.writeStatusToComment") !== false;
    let project: (ProjectDueField & { dueId?: string }) | undefined;
    const projectValue = configuredProject(folder);
    if (projectValue) {
      try {
        const info = await projectFor(client, repo, projectValue);
        project = { id: info.id, dueField: info.due?.name, dueId: info.due?.id };
      } catch (error) {
        // Without the `project` scope or access, sync still covers open/closed and the owner.
        logInfo(`Issue sync without project fields: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const remote = await remoteFor(client, repo, [...new Set(links.map((link) => link.number))], project, full);
    const edits: LineEdit[] = [];
    const records = new Map<string, SyncRecord>();
    for (const { match, number } of links) {
      const issue = remote.get(number);
      if (!issue) {
        continue;
      }
      const key = keyFor(repo, number);
      const record = state.records[key];
      const plan = planSync(
        localSide(match, shownStatus(match, config, key) === config.close),
        { closed: issue.closed, owner: issue.assignees[0], due: issue.due },
        record,
        { ownerIsLogin: looksLikeLogin, remoteDue: Boolean(project?.dueId && issue.itemId) },
      );
      let next = plan.record;
      for (const step of plan.steps) {
        try {
          switch (step.kind) {
            case "closeIssue":
            case "reopenIssue":
              await client.setIssueState(number, step.kind === "closeIssue");
              summary[step.kind === "closeIssue" ? "closed" : "reopened"] += 1;
              break;
            case "askClose":
              summary.asked.push({ match, number, key });
              break;
            case "setAssignee":
              await client.setAssignees(number, step.owner ? [step.owner] : []);
              break;
            case "setRemoteDue":
              if (project?.dueId && issue.itemId) {
                await (step.due
                  ? client.setDate(project.id, issue.itemId, project.dueId, step.due)
                  : client.clearDate(project.id, issue.itemId, project.dueId));
              }
              break;
            case "setOwner":
              if (writeToFile) {
                edits.push({ match, change: (line) => rewriteMetadata(line, match.column, currentTag(line, match), { owner: step.owner ?? null }) });
              } else {
                next = { ...next, local: { ...next.local, owner: match.meta?.owner } };
              }
              break;
            case "setLocalDue":
              if (writeToFile) {
                edits.push({ match, change: (line) => rewriteMetadata(line, match.column, currentTag(line, match), { due: step.due ?? null }) });
              } else {
                next = { ...next, local: { ...next.local, due: match.meta?.due } };
              }
              break;
            case "markDone":
            case "markOpen": {
              const status = step.kind === "markDone" ? config.close : config.reopen;
              if (writeToFile) {
                edits.push({ match, change: (line) => writeStatus(line, match.column, currentTag(line, match), status, config) });
              } else {
                overlay.set(key, { status, base: statusOf(match, config) });
                deps.onDidChangeOverlay();
              }
              summary.updated += 1;
              break;
            }
          }
        } catch (error) {
          if (error instanceof GitHubApiError && error.kind === "rateLimit") {
            throw error;
          }
          logError(`Syncing ${key} failed`, error);
          if (!silent) {
            void vscode.window.showWarningMessage(vscode.l10n.t("#{0}: {1}", number, describeError(error, repo)));
          }
          // Keep the old record, so the next sync tries again.
          next = record ?? next;
        }
      }
      records.set(key, next);
    }
    if (edits.length > 0) {
      await applyLineEdits(edits, true);
    }
    for (const [key, record] of records) {
      if (!summary.asked.some((item) => item.key === key)) {
        state.records[key] = record;
      }
    }
  };

  /** A TODO marked done whose open issue is seen for the first time: closing it is the user's call. */
  const askToClose = async (asked: Summary["asked"]): Promise<void> => {
    const close = vscode.l10n.t("Close Issues");
    const keep = vscode.l10n.t("Keep Open");
    const choice = await vscode.window.showInformationMessage(
      vscode.l10n.t("These TODOs are marked done but their GitHub issues are open: {0}. Close the issues?", asked.map((item) => `#${item.number}`).join(", ")),
      close,
      keep,
    );
    if (choice === undefined) {
      return;
    }
    for (const item of asked) {
      const repo = await repoForFolder(item.match);
      if (!repo) {
        continue;
      }
      let remoteClosed = false;
      if (choice === close) {
        const client = await clientFor(repo);
        if (!client) {
          return;
        }
        try {
          await client.setIssueState(item.number, true);
          remoteClosed = true;
        } catch (error) {
          void vscode.window.showWarningMessage(vscode.l10n.t("#{0}: {1}", item.number, describeError(error, repo)));
          continue;
        }
      }
      state.records[item.key] = {
        local: localSide(item.match, isClosedStatus(item.match, statusConfigFor(folderOf(item.match)))),
        // Owner and due date are unknown here; the next sync fills them in.
        remote: { closed: remoteClosed, owner: item.match.meta?.owner, due: item.match.meta?.due },
      };
    }
    persist();
  };

  const report = (summary: Summary, silent: boolean): void => {
    const parts: string[] = [];
    if (summary.closed > 0) {
      parts.push(vscode.l10n.t("{0} issue(s) closed", summary.closed));
    }
    if (summary.reopened > 0) {
      parts.push(vscode.l10n.t("{0} issue(s) reopened", summary.reopened));
    }
    if (summary.updated > 0) {
      parts.push(vscode.l10n.t("{0} TODO(s) updated from GitHub", summary.updated));
    }
    if (parts.length > 0) {
      vscode.window.setStatusBarMessage(`$(sync) TodoForge: ${parts.join(", ")}`, 6000);
    } else if (!silent && summary.asked.length === 0) {
      vscode.window.setStatusBarMessage(`$(check) ${vscode.l10n.t("TodoForge: TODOs and GitHub issues agree.")}`, 4000);
    }
    if (summary.asked.length > 0) {
      void askToClose(summary.asked);
    }
  };

  const run = async (silent: boolean, only: readonly TodoMatch[] | undefined): Promise<void> => {
    const candidates = (only ?? deps.all()).filter((match) => match.kind === "tag" && apiModeFor(folderOf(match)));
    const byRepo = new Map<string, { repo: GitHubRepo; links: Link[] }>();
    let count = 0;
    for (const match of candidates) {
      const number = linkedIssueNumber(match);
      if (number === undefined) {
        continue;
      }
      const repo = await repoForFolder(match);
      if (!repo) {
        continue;
      }
      count += 1;
      if (count > MAX_LINKED) {
        break;
      }
      const key = repoLabel(repo).toLowerCase();
      const entry = byRepo.get(key) ?? { repo, links: [] };
      entry.links.push({ match, number });
      byRepo.set(key, entry);
    }
    if (byRepo.size === 0) {
      if (!silent) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t("No TODO here carries a GitHub issue number yet, or todoforge.github.mode is not api. Create an issue from a TODO first."),
        );
      }
      return;
    }
    const summary: Summary = { closed: 0, reopened: 0, updated: 0, asked: [] };
    for (const { repo, links } of byRepo.values()) {
      // With a project, ask for the `project` scope; without it, sync still covers the rest.
      const wantsProject = Boolean(configuredProject(folderOf(links[0]?.match as TodoMatch)));
      let client = wantsProject ? await quietClientFor(repo, true) : undefined;
      client ??= await quietClientFor(repo);
      if (!client && !silent) {
        client = await clientFor(repo, { project: wantsProject });
      }
      if (!client) {
        continue;
      }
      try {
        await syncRepo(repo, links, silent, !silent, summary, client);
      } catch (error) {
        if (error instanceof GitHubApiError && error.kind === "rateLimit") {
          pausedUntil = error.resetAt?.getTime() ?? Date.now() + 15 * 60_000;
          showPaused();
          break;
        }
        logError(`Issue sync for ${repoLabel(repo)} failed`, error);
        if (!silent) {
          void vscode.window.showErrorMessage(describeError(error, repo));
        }
      }
    }
    persist();
    logInfo(`Issue sync: ${summary.closed} closed, ${summary.reopened} reopened, ${summary.updated} TODOs updated`);
    report(summary, silent);
  };

  const sync = async (options: { silent?: boolean; only?: readonly TodoMatch[] } = {}): Promise<void> => {
    const silent = options.silent ?? false;
    if (running) {
      await running;
      if (silent) {
        return;
      }
    }
    if (Date.now() < pausedUntil) {
      if (!silent) {
        showPaused();
      }
      return;
    }
    running = run(silent, options.only);
    try {
      await running;
    } finally {
      running = undefined;
    }
  };

  /** Saves come in bursts; one sync for the files saved in the last moment. */
  const savedSoon = (uri: string): void => {
    pendingSave.add(uri);
    if (saveTimer) {
      clearTimeout(saveTimer);
    }
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      const uris = new Set(pendingSave);
      pendingSave.clear();
      void sync({ silent: true, only: deps.all().filter((match) => uris.has(match.uri)) });
    }, 1500);
  };

  const subscriptions: vscode.Disposable[] = [
    statusBar,
    vscode.window.onDidChangeWindowState((event) => {
      if (!event.focused || !autoSyncOn() || Date.now() - lastFocusSync < FOCUS_INTERVAL_MS) {
        return;
      }
      lastFocusSync = Date.now();
      void sync({ silent: true });
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!autoSyncOn()) {
        return;
      }
      const uri = document.uri.toString();
      if (deps.all().some((match) => match.uri === uri && linkedIssueNumber(match) !== undefined)) {
        savedSoon(uri);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("todoforge.github.repository")) {
        repos.clear();
        resolved.clear();
      }
    }),
  ];

  const removeClosed = async (): Promise<void> => {
    const closed: TodoMatch[] = [];
    for (const match of deps.all()) {
      const number = match.kind === "tag" ? linkedIssueNumber(match) : undefined;
      const repo = number !== undefined ? await repoForFolder(match) : undefined;
      if (number !== undefined && repo && state.records[keyFor(repo, number)]?.remote.closed) {
        closed.push(match);
      }
    }
    if (closed.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("No TODO is linked to a closed issue (as of the last sync). Run Sync GitHub Issue Status first to check again."),
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      closed.map((match) => ({ label: `${match.tag}: ${match.text}`, description: `${match.relativePath}:${match.line + 1}`, picked: true, match })),
      { canPickMany: true, title: vscode.l10n.t("Remove TODOs whose issues are closed"), placeHolder: vscode.l10n.t("Untick any TODO you want to keep.") },
    );
    if (!picked || picked.length === 0) {
      return;
    }
    const remove = vscode.l10n.t("Remove {0} TODO(s)", picked.length);
    const confirm = await vscode.window.showWarningMessage(
      vscode.l10n.t("Remove {0} TODO comment(s) from your files? You can undo this in each file.", picked.length),
      { modal: true },
      remove,
    );
    if (confirm !== remove) {
      return;
    }
    // Bottom-up, so removing one line does not move the next TODO in the same file.
    const ordered = picked.map((item) => item.match).sort((a, b) => (a.uri === b.uri ? b.line - a.line : a.uri.localeCompare(b.uri)));
    let removed = 0;
    for (const match of ordered) {
      if (await removeTodo(match)) {
        removed += 1;
      }
    }
    vscode.window.setStatusBarMessage(`$(trash) ${vscode.l10n.t("TodoForge removed {0} TODO(s).", removed)}`, 5000);
  };

  const linkedIssue = async (match: TodoMatch): Promise<{ repo: GitHubRepo; number: number } | undefined> => {
    const number = match.kind === "tag" ? linkedIssueNumber(match) : undefined;
    const repo = number !== undefined ? await repoForFolder(match) : undefined;
    return number !== undefined && repo ? { repo, number } : undefined;
  };

  return {
    sync,
    removeClosed,
    linkedIssue,
    repoOf: repoForFolder,
    statusOf: (match) => {
      const config = statusConfigFor(folderOf(match));
      if (overlay.size === 0) {
        return statusOf(match, config);
      }
      const number = linkedIssueNumber(match);
      const repo = resolved.get(match.workspaceFolder ?? "");
      return shownStatus(match, config, number !== undefined && repo ? keyFor(repo, number) : undefined);
    },
    dispose: () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
      }
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
    },
  };
};
