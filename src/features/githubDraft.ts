import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as vscode from "vscode";

import { announceIssue, configuredLabels, createSignedIn, sharedLabels, type ApiIssueRequest } from "./githubCreate";
import { registerDraftSuggestions } from "./githubDraftSuggest";
import { configuredProject, createOne, resolveProject } from "./githubProject";
import { createWithSubIssues, resolveMilestone } from "./githubSubIssues";
import { documentOf } from "./notebooks";

import { logError, logInfo } from "../logger";
import type { TodoMatch } from "../types";
import { issueTitle, repoLabel, sameRepo, singleIssueBody, type GitHubRepo, type IssueItem } from "../utils/github";
import { GITHUB_COM, type CreatedIssue, type GitHubClient } from "../utils/githubApi";
import {
  codeContext,
  DRAFT_FIELDS,
  fieldAt,
  formatDraft,
  looksLikeLogin,
  parseDraft,
  type DraftFields,
} from "../utils/issueDraft";
import { latestDue, parentBody, type PlanProgress } from "../utils/issuePlan";

/**
 * The `NewIssue.md` draft behind the pencil button of **Create GitHub
 * Issue…** in `api` mode. It is a temporary file: faint hints on empty
 * fields, suggestions from GitHub (see githubDraftSuggest.ts), **Create
 * Issue** in the title bar, a CodeLens and Ctrl/Cmd+Enter. For several TODOs
 * it ends with a checklist of sub-issues.
 * Closing the tab cancels; creating the issue deletes it.
 */

export interface IssueDrafts {
  open(request: ApiIssueRequest, title: string): Promise<void>;
}

interface DraftState {
  request: ApiIssueRequest;
  /** Several TODOs: a parent issue with sub-issues. */
  multi: boolean;
  dir: string;
  uri: vscode.Uri;
  busy: boolean;
  /** Issues made by an earlier try that stopped halfway, and where they are. */
  progress: PlanProgress;
  progressRepo?: GitHubRepo;
}

export const DRAFT_FILE = "NewIssue.md";
export const DRAFT_CONTEXT = "todoforge.issueDraft";

const linesAround = 3;

/** The single-TODO description: the 1.6 body, the commit and the code around the TODO. */
const singleBody = async (repo: GitHubRepo, match: TodoMatch, item: IssueItem): Promise<string> => {
  const parts = [singleIssueBody(repo, item)];
  if (item.commit) {
    parts.push(`Commit: \`${item.commit.slice(0, 12)}\``);
  }
  try {
    const document = await documentOf(match);
    const from = Math.max(0, match.line - linesAround);
    const to = Math.min(document.lineCount - 1, match.line + linesAround);
    const lines: string[] = [];
    for (let line = from; line <= to; line += 1) {
      lines.push(document.lineAt(line).text);
    }
    const context = codeContext(lines, match.line - from, document.languageId, linesAround);
    if (context) {
      parts.push(context);
    }
  } catch (error) {
    logError("Reading the code around the TODO failed", error);
  }
  return parts.join("\n\n");
};

const mergeLabels = (...lists: readonly (readonly string[])[]): string[] => {
  const result: string[] = [];
  for (const label of lists.flat()) {
    if (!result.some((existing) => existing.toLowerCase() === label.toLowerCase())) {
      result.push(label);
    }
  }
  return result;
};

const repositoryText = (repo: GitHubRepo): string =>
  repo.base === GITHUB_COM ? `${repo.owner}/${repo.name}` : `${repo.base}/${repo.owner}/${repo.name}`;

const initialFields = async (request: ApiIssueRequest, title: string): Promise<DraftFields> => {
  const first = request.matches[0] as TodoMatch;
  const firstItem = request.items[0] as IssueItem;
  const configured = configuredLabels(first);
  const project = configuredProject(first.workspaceFolder ? vscode.Uri.file(first.workspaceFolder) : undefined);
  if (request.matches.length > 1) {
    return {
      title,
      repository: repositoryText(request.repo),
      assignees: [],
      labels: mergeLabels(configured, sharedLabels(request.matches)),
      milestone: "",
      project,
      // Empty Status: the parent goes to Backlog, and each sub-issue follows its own ~status.
      status: "",
      due: latestDue(request.matches.map((match) => match.meta?.due)) ?? "",
      body: parentBody(request.items),
      subIssues: request.items.map((item, index) => ({
        key: index + 1,
        included: true,
        title: issueTitle(item),
        location: item.cell !== undefined ? `${item.path} cell ${item.cell}` : `${item.path}:${item.line ?? ""}`,
      })),
    };
  }
  const owner = first.meta?.owner;
  return {
    title,
    repository: repositoryText(request.repo),
    assignees: looksLikeLogin(owner) ? [owner] : [],
    labels: mergeLabels(configured, first.meta?.labels ?? []),
    milestone: "",
    project,
    // Status is a project field; without a project the TODO's ~status is not sent.
    status: project ? (first.meta?.status ?? "") : "",
    due: first.meta?.due ?? "",
    body: await singleBody(request.repo, first, firstItem),
  };
};

const hintDecoration = vscode.window.createTextEditorDecorationType({
  after: { color: new vscode.ThemeColor("editorGhostText.foreground"), margin: "0 0 0 0.3em", fontStyle: "italic" },
});

/** Field lines sit right under the title; no need to look further down. */
const FIELD_SCAN_LINES = 12;

export const createIssueDrafts = (): IssueDrafts & vscode.Disposable => {
  const drafts = new Map<string, DraftState>();
  const lensEmitter = new vscode.EventEmitter<void>();
  const disposables: vscode.Disposable[] = [hintDecoration, lensEmitter];

  const stateOf = (uri: vscode.Uri | undefined): DraftState | undefined => (uri ? drafts.get(uri.toString()) : undefined);

  const updateContext = (): void => {
    void vscode.commands.executeCommand("setContext", DRAFT_CONTEXT, !!stateOf(vscode.window.activeTextEditor?.document.uri));
  };

  const updateHints = (editor: vscode.TextEditor | undefined): void => {
    if (!editor || !stateOf(editor.document.uri)) {
      return;
    }
    const document = editor.document;
    const options: vscode.DecorationOptions[] = [];
    const limit = Math.min(document.lineCount, FIELD_SCAN_LINES);
    for (let line = 1; line < limit; line += 1) {
      const text = document.lineAt(line).text;
      const field = fieldAt(text);
      if (!field || text.slice(field.valueStart).trim() !== "") {
        continue;
      }
      const hint = DRAFT_FIELDS.find((item) => item.key === field.key)?.hint ?? "";
      options.push({ range: new vscode.Range(line, text.length, line, text.length), renderOptions: { after: { contentText: hint } } });
    }
    editor.setDecorations(hintDecoration, options);
  };

  const remove = (state: DraftState): void => {
    drafts.delete(state.uri.toString());
    fs.rm(state.dir, { recursive: true, force: true }, (error) => {
      if (error) {
        logError("Removing the issue draft failed", error);
      }
    });
    updateContext();
  };

  const tabsOf = (uri: vscode.Uri): vscode.Tab[] =>
    vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString());

  const closeTabs = async (uri: vscode.Uri): Promise<void> => {
    const tabs = tabsOf(uri);
    if (tabs.length > 0) {
      await vscode.window.tabGroups.close(tabs, true);
    }
  };

  const open = async (request: ApiIssueRequest, title: string): Promise<void> => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "todoforge-issue-"));
    const file = path.join(dir, DRAFT_FILE);
    await fs.promises.writeFile(file, formatDraft(await initialFields(request, title)), "utf8");
    const uri = vscode.Uri.file(file);
    drafts.set(uri.toString(), { request, multi: request.matches.length > 1, dir, uri, busy: false, progress: { children: new Map() } });
    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    const end = document.lineAt(0).range.end;
    editor.selection = new vscode.Selection(end, end);
    updateContext();
    updateHints(editor);
    lensEmitter.fire();
  };

  /** Closes and deletes a draft whose issues exist. */
  const finish = async (state: DraftState, document: vscode.TextDocument): Promise<void> => {
    // Saved first so closing the tab does not ask about unsaved changes.
    if (document.isDirty) {
      await document.save();
    }
    await closeTabs(state.uri);
    remove(state);
  };

  const issueFrom = async (client: GitHubClient, repo: GitHubRepo, fields: DraftFields, match: TodoMatch | undefined): Promise<CreatedIssue> => {
    const milestone = await resolveMilestone(client, repo, fields.milestone);
    const project = await resolveProject(client, repo, fields.project, fields.status);
    const created = await createOne(
      client,
      { title: fields.title, body: fields.body, labels: fields.labels, assignees: fields.assignees, milestone },
      project,
      { status: fields.status || undefined, priority: match?.meta?.priority, due: fields.due || undefined },
    );
    logInfo(`Created issue #${created.number} in ${repoLabel(repo)} from a draft`);
    return created;
  };

  const submit = async (arg?: unknown): Promise<void> => {
    const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
    const state = stateOf(uri);
    if (!uri || !state) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("This is not an open TodoForge issue draft. Run Create GitHub Issue… on the TODO again."),
      );
      return;
    }
    if (state.busy) {
      return;
    }
    const document = await vscode.workspace.openTextDocument(uri);
    const { fields, repo, errors } = parseDraft(document.getText(), state.multi);
    if (errors.length > 0 || !repo) {
      void vscode.window.showErrorMessage(errors.join(" "));
      return;
    }
    const madeIn = state.progressRepo;
    if (state.progress.parent && madeIn && !sameRepo(madeIn, repo)) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t("#{0} is already in {1}. Set Repository back to it to create the rest.", state.progress.parent.number, repoLabel(madeIn)),
      );
      return;
    }
    state.busy = true;
    try {
      if (state.multi) {
        state.progressRepo = repo;
        const done = await createWithSubIssues({
          request: state.request,
          repo,
          parent: { title: fields.title, body: fields.body, labels: fields.labels, assignees: fields.assignees },
          children: (fields.subIssues ?? []).filter((item) => item.included).map((item) => ({ key: item.key, title: item.title })),
          milestone: fields.milestone,
          project: fields.project || undefined,
          status: fields.status || undefined,
          due: fields.due || undefined,
          progress: state.progress,
          fromDraft: true,
        });
        if (done) {
          await finish(state, document);
        } else if (tabsOf(uri).length === 0) {
          remove(state);
        }
        return;
      }
      const created = await createSignedIn(
        repo,
        (client) =>
          vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("GitHub: {0}", repoLabel(repo)) },
            async (progress) => {
              progress.report({ message: vscode.l10n.t("Creating the issue…") });
              return issueFrom(client, repo, fields, state.request.matches[0]);
            },
          ),
        undefined,
        { project: !!fields.project },
      );
      if (!created) {
        // The tab may have been closed while the request ran.
        if (tabsOf(uri).length === 0) {
          remove(state);
        }
        return;
      }
      await finish(state, document);
      await announceIssue(state.request, repo, created);
    } finally {
      state.busy = false;
    }
  };

  const cancel = async (arg?: unknown): Promise<void> => {
    const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
    const state = stateOf(uri);
    if (!uri || !state || state.busy) {
      return;
    }
    const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
    if (document?.isDirty) {
      await document.save();
    }
    await closeTabs(uri);
    remove(state);
  };

  const selector: vscode.DocumentSelector = { scheme: "file", pattern: `**/${DRAFT_FILE}` };
  disposables.push(
    ...registerDraftSuggestions(selector, (uri) => !!stateOf(uri)),
    vscode.commands.registerCommand("todoforge.github.createFromDraft", (arg?: unknown) =>
      submit(arg).catch((error: unknown) => logError("Creating the issue from the draft failed", error)),
    ),
    vscode.commands.registerCommand("todoforge.github.cancelDraft", (arg?: unknown) =>
      cancel(arg).catch((error: unknown) => logError("Cancelling the issue draft failed", error)),
    ),
    vscode.languages.registerCodeLensProvider(selector, {
      onDidChangeCodeLenses: lensEmitter.event,
      provideCodeLenses: (document) => {
        const state = stateOf(document.uri);
        if (!state) {
          return [];
        }
        const { repo, fields } = parseDraft(document.getText(), state.multi);
        const count = fields.subIssues?.filter((item) => item.included).length ?? 0;
        const range = new vscode.Range(0, 0, 0, 0);
        const title = !repo
          ? vscode.l10n.t("$(github) Create Issue")
          : state.multi
            ? vscode.l10n.t("$(github) Create Issue with {0} sub-issues in {1}", count, repoLabel(repo))
            : vscode.l10n.t("$(github) Create Issue in {0}", repoLabel(repo));
        return [
          new vscode.CodeLens(range, { title, command: "todoforge.github.createFromDraft", arguments: [document.uri] }),
          new vscode.CodeLens(range, { title: vscode.l10n.t("Cancel"), command: "todoforge.github.cancelDraft", arguments: [document.uri] }),
        ];
      },
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      updateContext();
      updateHints(editor);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (!stateOf(event.document.uri)) {
        return;
      }
      for (const editor of vscode.window.visibleTextEditors) {
        if (editor.document === event.document) {
          updateHints(editor);
        }
      }
      // The CodeLens names the repository and counts the ticked sub-issues.
      lensEmitter.fire();
    }),
    // Closing the last tab of a draft cancels it.
    vscode.window.tabGroups.onDidChangeTabs((event) => {
      for (const tab of event.closed) {
        const uri = tab.input instanceof vscode.TabInputText ? tab.input.uri : undefined;
        const state = stateOf(uri);
        if (uri && state && !state.busy && tabsOf(uri).length === 0) {
          remove(state);
        }
      }
    }),
  );

  return {
    open,
    dispose: () => {
      for (const state of drafts.values()) {
        try {
          fs.rmSync(state.dir, { recursive: true, force: true });
        } catch (error) {
          logError("Removing the issue draft failed", error);
        }
      }
      drafts.clear();
      for (const disposable of disposables) {
        disposable.dispose();
      }
    },
  };
};
