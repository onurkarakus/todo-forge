import * as vscode from "vscode";

import { configuredProject, looksLikeLogin, projectInfo } from "./githubCreate";
import { removeTodo } from "./editing";
import { applyLineEdits, type LineEdit } from "./githubLink";
import { apiModeFor, clientFor, describeError, issuesCreated, repositoryText } from "./githubSession";

import type { GitContext } from "../git/gitContext";
import { logError, logInfo } from "../logger";
import { rewriteMetadata } from "../syntax/metadata";
import { isClosedStatus, statusConfigFrom, statusOf, writeStatus, type StatusConfig } from "../syntax/status";
import type { TodoMatch } from "../types";
import { parseRepositorySetting, pickGitHubRepo, type GitHubRepo } from "../utils/github";
import { GitHubApiError, type GitHubClient, type RemoteIssue } from "../utils/githubApi";
import { issueKey, linkedIssueNumber, planSync, type SyncRecord, type SyncSide } from "../utils/issueSync";

/**
 * Two-way open/closed sync (plus owner and due date) between TODOs that carry
 * an issue number and their GitHub issues. Only in `api` mode, and only when
 * the user acts, the window gets focus or a TODO's status changes on save.
 */

export interface IssueSyncDeps {
  all: () => readonly TodoMatch[];
  git: GitContext;
  memento: vscode.Memento;
  /** Called when the status shown for a TODO changed without a file edit. */
  onDidChangeOverlay: () => void;
}

export interface LinkedIssue {
  repo: GitHubRepo;
  number: number;
}

export interface IssueSync extends vscode.Disposable {
  /** Runs a sync. Silent runs never prompt for sign-in and show no messages. */
  sync: (options?: { silent?: boolean; only?: readonly TodoMatch[] }) => Promise<void>;
  /** The status shown for a TODO, including a status from GitHub that was not written to the file. */
  statusOf: (match: TodoMatch) => string | undefined;
  linkedIssue: (match: TodoMatch) => Promise<LinkedIssue | undefined>;
  /** The GitHub repository of the TODO's workspace folder, from the setting or the git remote. */
  repoOf: (match: TodoMatch) => Promise<GitHubRepo | undefined>;
  removeClosed: () => Promise<void>;
  /** Pushes a status the user set from TodoForge right away. */
  statusChanged: (matches: readonly TodoMatch[]) => void;
}

interface RepoState {
  since?: string;
  etag?: string;
}

interface StoredState {
  records: Record<string, SyncRecord>;
  repos: Record<string, RepoState>;
}

const STATE_KEY = "todoforge.github.sync.v1";
const FOCUS_INTERVAL_MS = 60_000;
const MAX_LINKED = 300;

export const statusConfigFor = (folder: vscode.Uri | undefined): StatusConfig => {
  const config = vscode.workspace.getConfiguration("todoforge", folder);
  return statusConfigFrom(config.get("github.statusMode"), config.get("github.statusTag"));
};

const folderOf = (match: TodoMatch): vscode.Uri | undefined =>
  match.workspaceFolder ? vscode.Uri.file(match.workspaceFolder) : undefined;

const localSide = (match: TodoMatch, closed: boolean): SyncSide => ({
  closed,
  owner: match.meta?.owner,
  due: match.meta?.due,
});

export const createIssueSync = (deps: IssueSyncDeps): IssueSync => {
  const stored = deps.memento.get<StoredState>(STATE_KEY);
  const state: StoredState = { records: { ...(stored?.records ?? {}) }, repos: { ...(stored?.repos ?? {}) } };
  /** Status from GitHub that was not written to the file; ignored once the file's own status changes. */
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

  const repoForFolder = (match: TodoMatch): Promise<GitHubRepo | undefined> => {
    const folder = match.workspaceFolder ?? "";
    let pending = repos.get(folder);
    if (!pending) {
      pending = (async () => {
        const configured = (vscode.workspace.getConfiguration("todoforge", folderOf(match)).get<string>("github.repository") ?? "").trim();
        if (configured) {
          const repo = parseRepositorySetting(configured);
          resolved.set(folder, repo);
          return repo;
        }
        try {
          const facts = await deps.git.issueFacts([match]);
          const repo = pickGitHubRepo(facts.get(match.id)?.remotes ?? []);
          resolved.set(folder, repo);
          return repo;
        } catch (error) {
          logError("Reading git remotes for issue sync failed", error);
          return undefined;
        }
      })();
      repos.set(folder, pending);
    }
    return pending;
  };

  const linkedIssue = async (match: TodoMatch): Promise<LinkedIssue | undefined> => {
    if (match.kind !== "tag") {
      return undefined;
    }
    const number = linkedIssueNumber(match);
    if (number === undefined) {
      return undefined;
    }
    const repo = await repoForFolder(match);
    return repo ? { repo, number } : undefined;
  };

  const keyOf = (link: LinkedIssue): string => issueKey(repositoryText(link.repo), link.number);

  const shownStatus = (match: TodoMatch, config: StatusConfig, key: string | undefined): string | undefined => {
    const own = statusOf(match, config);
    const extra = key ? overlay.get(key) : undefined;
    return extra && extra.base === own ? extra.status : own;
  };

  const showPaused = (): void => {
    const until = new Date(pausedUntil);
    statusBar.text = `$(clock) ${vscode.l10n.t("GitHub limit")}`;
    statusBar.tooltip = vscode.l10n.t("GitHub's request limit was reached. TodoForge waits until {0} before it syncs issues again.", until.toLocaleTimeString());
    statusBar.show();
    setTimeout(() => {
      if (Date.now() >= pausedUntil) {
        statusBar.hide();
      }
    }, Math.max(1000, pausedUntil - Date.now()) + 1000);
  };

  const remoteFor = async (
    client: GitHubClient,
    repo: GitHubRepo,
    numbers: number[],
    project: { id: string; dueField?: string } | undefined,
    full: boolean,
  ): Promise<Map<number, RemoteIssue>> => {
    const repoKey = repositoryText(repo).toLowerCase();
    const repoState = state.repos[repoKey] ?? {};
    const started = new Date(Date.now() - 5000).toISOString();
    const unknown = numbers.filter((number) => !state.records[issueKey(repositoryText(repo), number)]);
    let wanted = new Set<number>(full || !repoState.since ? numbers : unknown);
    if (!full && repoState.since) {
      const changed = await client.changedSince(repoState.since, repoState.etag);
      if (!changed.notModified) {
        const linked = new Set(numbers);
        for (const issue of changed.issues) {
          if (linked.has(issue.number)) {
            wanted.add(issue.number);
          }
        }
        // Keep `since` while nothing changes, so GitHub can answer 304 for the same address.
        state.repos[repoKey] = changed.issues.length > 0 ? { since: started } : { since: repoState.since, etag: changed.etag };
      }
    } else {
      state.repos[repoKey] = { since: started };
    }
    wanted = new Set([...wanted].filter((number) => numbers.includes(number)));
    const fetched = wanted.size > 0 ? await client.issueStates([...wanted], project) : new Map<number, RemoteIssue>();
    const result = new Map<number, RemoteIssue>();
    for (const number of numbers) {
      const issue = fetched.get(number);
      if (issue) {
        result.set(number, issue);
        continue;
      }
      if (wanted.has(number)) {
        // Not an issue (a pull request or a missing number): leave this TODO alone.
        continue;
      }
      const record = state.records[issueKey(repositoryText(repo), number)];
      if (record) {
        result.set(number, {
          number,
          closed: record.remote.closed,
          assignees: record.remote.owner ? [record.remote.owner] : [],
          due: record.remote.due,
          updatedAt: "",
        });
      }
    }
    return result;
  };

  const syncRepo = async (
    repo: GitHubRepo,
    links: { match: TodoMatch; number: number }[],
    silent: boolean,
    full: boolean,
    summary: { closed: number; reopened: number; updated: number; asked: { match: TodoMatch; number: number; key: string }[] },
    client: GitHubClient,
  ): Promise<void> => {
    const first = links[0]?.match;
    if (!first) {
      return;
    }
    const folder = folderOf(first);
    const config = statusConfigFor(folder);
    const writeToFile = vscode.workspace.getConfiguration("todoforge", folder).get<boolean>("github.writeStatusToComment") !== false;
    let project: { id: string; dueField?: string; dueId?: string } | undefined;
    const projectValue = configuredProject(folder);
    if (projectValue) {
      try {
        const info = await projectInfo(client, projectValue);
        project = info ? { id: info.id, dueField: info.due?.name, dueId: info.due?.id } : undefined;
      } catch (error) {
        // Without the `project` scope or access, sync still covers open/closed and assignees.
        logInfo(`Issue sync without project fields: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const numbers = [...new Set(links.map((link) => link.number))];
    const remote = await remoteFor(client, repo, numbers, project, full);
    const edits: LineEdit[] = [];
    const records = new Map<string, SyncRecord>();
    for (const { match, number } of links) {
      const issue = remote.get(number);
      if (!issue) {
        continue;
      }
      const key = issueKey(repositoryText(repo), number);
      const record = state.records[key];
      const closed = shownStatus(match, config, key) === config.close;
      const plan = planSync(
        localSide(match, closed),
        { closed: issue.closed, owner: issue.assignees[0], due: issue.due },
        record,
        { ownerIsLogin: looksLikeLogin, remoteDue: Boolean(project?.dueId && issue.itemId) },
      );
      const next = plan.record;
      for (const step of plan.steps) {
        try {
          switch (step.kind) {
            case "closeIssue":
              await client.updateIssue(number, { state: "closed", stateReason: "completed" });
              summary.closed += 1;
              break;
            case "reopenIssue":
              await client.updateIssue(number, { state: "open", stateReason: "reopened" });
              summary.reopened += 1;
              break;
            case "setAssignee":
              await client.updateIssue(number, { assignees: step.owner ? [step.owner] : [] });
              break;
            case "setRemoteDue":
              if (project?.dueId && issue.itemId) {
                if (step.due) {
                  await client.setDate(project.id, issue.itemId, project.dueId, step.due);
                } else {
                  await client.clearDate(project.id, issue.itemId, project.dueId);
                }
              }
              break;
            case "askClose":
              summary.asked.push({ match, number, key });
              break;
            case "markDone":
            case "markOpen": {
              const status = step.kind === "markDone" ? config.close : config.reopen;
              if (writeToFile) {
                edits.push({ match, change: (line) => writeStatus(line, match.column, match.tag, status, config) });
              } else {
                overlay.set(key, { status, base: statusOf(match, config) });
                deps.onDidChangeOverlay();
              }
              summary.updated += 1;
              break;
            }
            case "setOwner":
              if (writeToFile) {
                edits.push({ match, change: (line) => rewriteMetadata(line, match.column, currentTag(line, match), { owner: step.owner ?? null }) });
              } else {
                next.local.owner = match.meta?.owner;
              }
              break;
            case "setLocalDue":
              if (writeToFile) {
                edits.push({ match, change: (line) => rewriteMetadata(line, match.column, currentTag(line, match), { due: step.due ?? null }) });
              } else {
                next.local.due = match.meta?.due;
              }
              break;
          }
        } catch (error) {
          if (error instanceof GitHubApiError && error.kind === "rateLimit") {
            throw error;
          }
          logError(`Syncing ${key} failed`, error);
          if (!silent) {
            void vscode.window.showWarningMessage(vscode.l10n.t("#{0}: {1}", number, describeError(error, repo)));
          }
          // Keep the old record for this side so the next sync tries again.
          if (record) {
            next.local = record.local;
            next.remote = record.remote;
          }
        }
      }
      records.set(key, next);
    }
    if (edits.length > 0) {
      await applyLineEdits(edits, true);
    }
    for (const [key, record] of records) {
      if (summary.asked.some((item) => item.key === key)) {
        continue;
      }
      state.records[key] = record;
    }
  };

  const sync = async (options: { silent?: boolean; only?: readonly TodoMatch[] } = {}): Promise<void> => {
    if (running) {
      await running;
      if (options.silent) {
        return;
      }
    }
    const silent = options.silent ?? false;
    if (Date.now() < pausedUntil) {
      if (!silent) {
        showPaused();
      }
      return;
    }
    running = (async () => {
      const candidates = (options.only ?? deps.all()).filter((match) => match.kind === "tag" && apiModeFor(folderOf(match)));
      const byRepo = new Map<string, { repo: GitHubRepo; links: { match: TodoMatch; number: number }[] }>();
      let count = 0;
      for (const match of candidates) {
        if (count >= MAX_LINKED) {
          break;
        }
        const link = await linkedIssue(match);
        if (!link) {
          continue;
        }
        count += 1;
        const key = repositoryText(link.repo).toLowerCase();
        const entry = byRepo.get(key) ?? { repo: link.repo, links: [] };
        entry.links.push({ match, number: link.number });
        byRepo.set(key, entry);
      }
      if (byRepo.size === 0) {
        if (!silent) {
          void vscode.window.showInformationMessage(vscode.l10n.t("No TODO here carries a GitHub issue number yet. Create an issue from a TODO first."));
        }
        return;
      }
      const summary = { closed: 0, reopened: 0, updated: 0, asked: [] as { match: TodoMatch; number: number; key: string }[] };
      for (const { repo, links } of byRepo.values()) {
        const wantsProject = Boolean(configuredProject(folderOf(links[0]?.match as TodoMatch)));
        let client = await clientFor(repo, { silent: true, project: wantsProject });
        if (!client && wantsProject) {
          client = await clientFor(repo, { silent: true });
        }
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
          logError(`Issue sync for ${repositoryText(repo)} failed`, error);
          if (!silent) {
            void vscode.window.showErrorMessage(describeError(error, repo));
          }
        }
      }
      persist();
      const changes = summary.closed + summary.reopened + summary.updated;
      if (changes > 0) {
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
        vscode.window.setStatusBarMessage(`$(sync) TodoForge: ${parts.join(", ")}`, 6000);
      } else if (!silent && summary.asked.length === 0) {
        vscode.window.setStatusBarMessage(`$(check) ${vscode.l10n.t("TodoForge: TODOs and GitHub issues agree.")}`, 4000);
      }
      if (summary.asked.length > 0) {
        void askToClose(summary.asked);
      }
    })();
    try {
      await running;
    } finally {
      running = undefined;
    }
  };

  /** A TODO marked done whose issue is open, first seen: closing is the user's call. */
  const askToClose = async (asked: { match: TodoMatch; number: number; key: string }[]): Promise<void> => {
    const close = vscode.l10n.t("Close Issues");
    const keep = vscode.l10n.t("Keep Open");
    const numbers = asked.map((item) => `#${item.number}`).join(", ");
    const choice = await vscode.window.showInformationMessage(
      vscode.l10n.t("These TODOs are marked done but their GitHub issues are open: {0}. Close the issues?", numbers),
      close,
      keep,
    );
    if (choice === undefined) {
      return;
    }
    for (const item of asked) {
      const config = statusConfigFor(folderOf(item.match));
      const link = await linkedIssue(item.match);
      if (!link) {
        continue;
      }
      let remoteClosed = false;
      if (choice === close) {
        const client = await clientFor(link.repo);
        if (!client) {
          return;
        }
        try {
          await client.updateIssue(item.number, { state: "closed", stateReason: "completed" });
          remoteClosed = true;
        } catch (error) {
          void vscode.window.showWarningMessage(vscode.l10n.t("#{0}: {1}", item.number, describeError(error, link.repo)));
          continue;
        }
      }
      const closed = isClosedStatus(item.match, config);
      state.records[item.key] = {
        local: localSide(item.match, closed),
        remote: { closed: remoteClosed, owner: undefined, due: undefined },
      };
    }
    persist();
  };

  const statusChanged = (matches: readonly TodoMatch[]): void => {
    for (const match of matches) {
      pendingSave.add(match.uri);
    }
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

  const removeClosed = async (): Promise<void> => {
    const closed: TodoMatch[] = [];
    for (const match of deps.all()) {
      if (match.kind !== "tag") {
        continue;
      }
      const link = await linkedIssue(match);
      if (!link) {
        continue;
      }
      const record = state.records[keyOf(link)];
      if (record?.remote.closed) {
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
      closed.map((match) => ({
        label: `${match.tag}: ${match.text}`,
        description: `${match.relativePath}:${match.line + 1}`,
        picked: true,
        match,
      })),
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

  const subscriptions: vscode.Disposable[] = [
    statusBar,
    issuesCreated.event(() => {
      setTimeout(() => void sync({ silent: true }), 2000);
    }),
    vscode.window.onDidChangeWindowState((event) => {
      if (!event.focused || Date.now() - lastFocusSync < FOCUS_INTERVAL_MS) {
        return;
      }
      if (vscode.workspace.getConfiguration("todoforge").get<boolean>("github.autoSync") === false) {
        return;
      }
      lastFocusSync = Date.now();
      void sync({ silent: true });
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (vscode.workspace.getConfiguration("todoforge").get<boolean>("github.autoSync") === false) {
        return;
      }
      const uri = document.uri.toString();
      const touched = deps.all().filter((match) => match.uri === uri && linkedIssueNumber(match) !== undefined);
      if (touched.length > 0) {
        statusChanged(touched);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("todoforge.github.repository")) {
        repos.clear();
        resolved.clear();
      }
    }),
  ];

  return {
    sync,
    statusOf: (match) => {
      const config = statusConfigFor(folderOf(match));
      if (overlay.size === 0) {
        return statusOf(match, config);
      }
      const number = linkedIssueNumber(match);
      const repo = resolved.get(match.workspaceFolder ?? "");
      return shownStatus(match, config, number !== undefined && repo ? issueKey(repositoryText(repo), number) : undefined);
    },
    linkedIssue,
    repoOf: repoForFolder,
    removeClosed,
    statusChanged,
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

/** The tag as written on the line now; a tag-mode status change may have renamed it. */
const currentTag = (line: string, match: TodoMatch): string => {
  const word = /^[^\s(:]+/.exec(line.slice(match.column))?.[0];
  return word ?? match.tag;
};
