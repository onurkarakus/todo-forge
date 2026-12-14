import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as vscode from "vscode";

import {
  configuredLabels,
  configuredProject,
  executePlan,
  looksLikeLogin,
  parentDefaults,
  projectInfo,
  repoAssignees,
  repoLabels,
  specForTodo,
  type ApiIssueRequest,
  type CreatePlan,
} from "./githubCreate";
import { clientFor, repoFromText, repositoryText } from "./githubSession";
import { documentOf } from "./notebooks";

import { logError } from "../logger";
import type { TodoMatch } from "../types";
import { issueTitle, repoLabel, singleIssueBody, type GitHubRepo, type IssueItem } from "../utils/github";
import { parseProject, type CreatedIssue, type GitHubClient } from "../utils/githubApi";
import {
  codeContext,
  DRAFT_FIELDS,
  fieldAt,
  formatDraft,
  parseDraft,
  type DraftFields,
  type DraftSubIssue,
} from "../utils/issueDraft";

/**
 * The temporary `NewIssue.md` draft for **Create GitHub Issue…** in `api`
 * mode: open, suggestions on the field lines, faint hints on empty fields,
 * **Create Issue** in the title bar and a CodeLens, and clean-up.
 */

export interface IssueDrafts {
  open(request: ApiIssueRequest, title: string): Promise<void>;
}

interface DraftState {
  request: ApiIssueRequest;
  multi: boolean;
  dir: string;
  uri: vscode.Uri;
  done: { parent?: CreatedIssue; children: Map<string, CreatedIssue> };
  busy: boolean;
}

export const DRAFT_FILE = "NewIssue.md";

/** Fields with a list from GitHub; Repository and Due are typed. */
const PICKABLE: readonly string[] = ["assignees", "labels", "milestone", "project", "status"];

interface Choice {
  value: string;
  detail?: string;
  color?: string;
}
export const DRAFT_CONTEXT = "todoforge.issueDraft";

const folderOf = (match: TodoMatch | undefined): vscode.Uri | undefined =>
  match?.workspaceFolder ? vscode.Uri.file(match.workspaceFolder) : undefined;

/** The single-TODO body in the draft: the 1.6 body, the commit and the code around the TODO. */
const draftBody = async (repo: GitHubRepo, match: TodoMatch, item: IssueItem): Promise<string> => {
  const parts = [singleIssueBody(repo, item)];
  if (item.commit) {
    parts.push(`Commit: \`${item.commit.slice(0, 12)}\``);
  }
  try {
    const document = await documentOf(match);
    const lines: string[] = [];
    const from = Math.max(0, match.line - 3);
    const to = Math.min(document.lineCount - 1, match.line + 3);
    for (let line = from; line <= to; line += 1) {
      lines.push(document.lineAt(line).text);
    }
    const context = codeContext(lines, match.line - from, document.languageId);
    if (context) {
      parts.push(context);
    }
  } catch (error) {
    logError("Reading the code around the TODO failed", error);
  }
  return parts.join("\n\n");
};

const initialFields = async (request: ApiIssueRequest, title: string): Promise<DraftFields> => {
  const { matches, items, target } = request;
  const first = matches[0] as TodoMatch;
  const firstItem = items[0] as IssueItem;
  const folder = folderOf(first);
  const labels = configuredLabels(folder);
  const project = configuredProject(folder);
  if (matches.length > 1) {
    const subIssues: DraftSubIssue[] = matches.map((match, index) => {
      const item = items[index] ?? firstItem;
      return {
        key: index + 1,
        included: true,
        title: issueTitle(item),
        location: item.cell !== undefined ? `${item.path} cell ${item.cell}` : `${item.path}:${item.line ?? ""}`,
      };
    });
    const parent = parentDefaults(matches, items, labels);
    return {
      title,
      repository: repositoryText(target.repo),
      assignees: [],
      labels: parent.labels,
      milestone: "",
      project,
      status: "",
      due: parent.due ?? "",
      body: parent.body,
      subIssues,
    };
  }
  const tagLabel = first.kind === "tag" ? [first.tag] : [];
  const allLabels: string[] = [];
  for (const label of [...labels, ...(first.meta?.labels ?? []), ...tagLabel]) {
    if (!allLabels.some((existing) => existing.toLowerCase() === label.toLowerCase())) {
      allLabels.push(label);
    }
  }
  return {
    title: title || issueTitle(firstItem),
    repository: repositoryText(target.repo),
    assignees: looksLikeLogin(first.meta?.owner) ? [first.meta.owner] : [],
    labels: allLabels,
    milestone: "",
    project,
    // Status is a project field; without a project the TODO's ~status is not sent.
    status: project ? (first.meta?.status ?? "") : "",
    due: first.meta?.due ?? "",
    body: await draftBody(target.repo, first, firstItem),
  };
};

const hintDecoration = vscode.window.createTextEditorDecorationType({
  after: { color: new vscode.ThemeColor("editorGhostText.foreground"), margin: "0 0 0 0.3em", fontStyle: "italic" },
});

/** What a suggestion inserts, and the text it replaces on the field line. */
const replaceRange = (line: string, lineNumber: number, character: number, list: boolean, valueStart: number): vscode.Range => {
  if (!list) {
    return new vscode.Range(lineNumber, valueStart, lineNumber, line.length);
  }
  const before = line.slice(0, character);
  const comma = before.lastIndexOf(",");
  let start = comma >= valueStart ? comma + 1 : valueStart;
  while (start < character && /[\s@]/.test(line[start] ?? "")) {
    start += 1;
  }
  const rest = line.slice(character);
  const next = rest.indexOf(",");
  const end = next >= 0 ? character + next : line.length;
  return new vscode.Range(lineNumber, start, lineNumber, Math.max(start, end - (/\s+$/.exec(line.slice(start, end))?.[0].length ?? 0)));
};

export const createIssueDrafts = (): IssueDrafts & vscode.Disposable => {
  const drafts = new Map<string, DraftState>();
  const clients = new Map<string, GitHubClient>();
  const disposables: vscode.Disposable[] = [hintDecoration];
  const lensEmitter = new vscode.EventEmitter<void>();
  disposables.push(lensEmitter);

  const stateOf = (uri: vscode.Uri | undefined): DraftState | undefined => (uri ? drafts.get(uri.toString()) : undefined);

  const updateContext = (): void => {
    const active = vscode.window.activeTextEditor;
    void vscode.commands.executeCommand("setContext", DRAFT_CONTEXT, !!stateOf(active?.document.uri));
  };

  const updateHints = (editor: vscode.TextEditor | undefined): void => {
    if (!editor || !stateOf(editor.document.uri)) {
      return;
    }
    const options: vscode.DecorationOptions[] = [];
    const document = editor.document;
    const limit = Math.min(document.lineCount, 20);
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

  const closeTab = async (uri: vscode.Uri): Promise<void> => {
    const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString());
    if (tabs.length > 0) {
      await vscode.window.tabGroups.close(tabs, true);
    }
  };

  const open = async (request: ApiIssueRequest, title: string): Promise<void> => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "todoforge-issue-"));
    const file = path.join(dir, DRAFT_FILE);
    const fields = await initialFields(request, title);
    await fs.promises.writeFile(file, formatDraft(fields), "utf8");
    const uri = vscode.Uri.file(file);
    drafts.set(uri.toString(), { request, multi: request.matches.length > 1, dir, uri, done: { children: new Map() }, busy: false });
    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    const titleLine = document.lineAt(0);
    editor.selection = new vscode.Selection(titleLine.range.end, titleLine.range.end);
    updateContext();
    updateHints(editor);
    lensEmitter.fire();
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
    const parsed = parseDraft(document.getText(), state.multi);
    if (parsed.errors.length > 0 || !parsed.repo) {
      void vscode.window.showErrorMessage(parsed.errors.join(" "));
      return;
    }
    const { request } = state;
    const fields = parsed.fields;
    const first = request.matches[0] as TodoMatch;
    const labels = configuredLabels(folderOf(first));
    const children: CreatePlan["children"][number][] = [];
    for (const sub of fields.subIssues ?? []) {
      const match = request.matches[sub.key - 1];
      const item = request.items[sub.key - 1];
      if (!sub.included || !match || !item) {
        continue;
      }
      children.push({ ...specForTodo(match, item, parsed.repo, labels, "filter"), title: sub.title, key: String(sub.key), match });
    }
    const plan: CreatePlan = {
      repo: parsed.repo,
      parent: {
        title: fields.title,
        body: fields.body,
        labels: fields.labels,
        assignees: fields.assignees,
        assigneeMode: "strict",
        milestone: fields.milestone,
        status: fields.status,
        priority: state.multi ? undefined : first.meta?.priority,
        due: fields.due || undefined,
        match: state.multi ? undefined : first,
      },
      children,
      project: fields.project || undefined,
    };
    state.busy = true;
    try {
      const { ok } = await executePlan(plan, { ticketUrl: request.ticketUrl, openBrowser: request.openBrowser, done: state.done });
      if (ok) {
        if (document.isDirty) {
          await document.save();
        }
        await closeTab(uri);
        remove(state);
      }
    } finally {
      state.busy = false;
    }
  };

  const cancel = async (arg?: unknown): Promise<void> => {
    const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
    const state = stateOf(uri);
    if (!uri || !state) {
      return;
    }
    const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
    if (document?.isDirty) {
      await document.save();
    }
    await closeTab(uri);
    remove(state);
  };

  /** One signed-in client per repository and draft session; suggestions never prompt on their own. */
  const suggestionClient = async (repo: GitHubRepo, project: boolean, prompt: boolean): Promise<GitHubClient | undefined> => {
    const key = `${repositoryText(repo)}|${project}`;
    const hit = clients.get(key);
    if (hit) {
      return hit;
    }
    const client = await clientFor(repo, { project, silent: !prompt });
    if (client) {
      clients.set(key, client);
    }
    return client;
  };

  const headerLine = (document: vscode.TextDocument, key: string): number => {
    const limit = Math.min(document.lineCount, 20);
    for (let line = 1; line < limit; line += 1) {
      if (fieldAt(document.lineAt(line).text)?.key === key) {
        return line;
      }
    }
    return -1;
  };

  const headerValue = (document: vscode.TextDocument, key: string): string => {
    const limit = Math.min(document.lineCount, 20);
    for (let line = 1; line < limit; line += 1) {
      const text = document.lineAt(line).text;
      const field = fieldAt(text);
      if (field?.key === key) {
        return text.slice(field.valueStart).trim();
      }
    }
    return "";
  };

  /** Values GitHub offers for one draft field; shared by suggestions and the "/" picker. */
  const choicesFor = async (key: string, client: GitHubClient, repo: GitHubRepo, document: vscode.TextDocument): Promise<Choice[]> => {
    switch (key) {
      case "labels":
        return (await repoLabels(client, repo)).map((label) => ({
          value: label.name,
          detail: label.description || undefined,
          color: label.color ? `#${label.color}` : undefined,
        }));
      case "assignees":
        return (await repoAssignees(client, repo)).map((login) => ({ value: login }));
      case "milestone":
        return (await client.listMilestones()).map((milestone) => ({
          value: milestone.title,
          detail: vscode.l10n.t("Milestone #{0}", milestone.number),
        }));
      case "project":
        return (await client.listProjects(repo.owner)).map((project) => ({
          value: `${repo.owner}/${project.number}`,
          detail: project.title,
        }));
      case "status": {
        const project = headerValue(document, "project");
        if (!parseProject(project)) {
          return [];
        }
        const info = await projectInfo(client, project);
        return (info?.status?.options ?? []).map((option) => ({ value: option.name, detail: info?.title }));
      }
      default:
        return [];
    }
  };

  const kindOf = (key: string): vscode.CompletionItemKind => {
    switch (key) {
      case "labels":
        return vscode.CompletionItemKind.Color;
      case "assignees":
        return vscode.CompletionItemKind.User;
      case "milestone":
        return vscode.CompletionItemKind.Event;
      case "project":
        return vscode.CompletionItemKind.Module;
      default:
        return vscode.CompletionItemKind.EnumMember;
    }
  };

  /** "/" at the start of a body line: one entry per field that opens the picker for it. */
  const fieldMenu = (line: number, character: number, uri: vscode.Uri): vscode.CompletionItem[] =>
    DRAFT_FIELDS.filter((field) => PICKABLE.includes(field.key)).map((field, index) => {
      const item = new vscode.CompletionItem(`/${field.name}`, vscode.CompletionItemKind.Field);
      item.detail = field.hint;
      item.insertText = "";
      item.sortText = String(index).padStart(2, "0");
      item.range = new vscode.Range(line, character - 1, line, character);
      item.command = { command: "todoforge.github.pickField", title: "", arguments: [uri, field.key] };
      return item;
    });

  const suggestions = async (document: vscode.TextDocument, position: vscode.Position): Promise<vscode.CompletionItem[] | undefined> => {
    if (!stateOf(document.uri) || position.line === 0) {
      return undefined;
    }
    const text = document.lineAt(position.line).text;
    const field = fieldAt(text);
    if (!field) {
      return text.slice(0, position.character).trim() === "/" ? fieldMenu(position.line, position.character, document.uri) : undefined;
    }
    if (position.character < field.valueStart || !PICKABLE.includes(field.key)) {
      return undefined;
    }
    const repo = repoFromText(headerValue(document, "repository"));
    if (!repo) {
      return undefined;
    }
    const needsProject = field.key === "project" || field.key === "status";
    const client = await suggestionClient(repo, needsProject, false);
    if (!client) {
      const item = new vscode.CompletionItem(vscode.l10n.t("Sign in to GitHub for suggestions…"), vscode.CompletionItemKind.Event);
      item.insertText = "";
      item.filterText = text.slice(field.valueStart);
      item.command = { command: "todoforge.github.signInForSuggestions", title: "", arguments: [repositoryText(repo), needsProject] };
      return [item];
    }
    const list = field.key === "labels" || field.key === "assignees";
    const range = replaceRange(text, position.line, position.character, list, field.valueStart);
    // A "/" typed in the value opens the same list; it is replaced by the pick.
    const slash = document.getText(range).trimStart().startsWith("/");
    try {
      const choices = await choicesFor(field.key, client, repo, document);
      if (choices.length === 0 && field.key === "status" && !parseProject(headerValue(document, "project"))) {
        const item = new vscode.CompletionItem(vscode.l10n.t("Set Projects first"), vscode.CompletionItemKind.Text);
        item.insertText = "";
        return [item];
      }
      return choices.map((choice) => {
        const item = new vscode.CompletionItem(choice.value, kindOf(field.key));
        item.range = range;
        item.detail = choice.detail;
        item.documentation = choice.color;
        item.filterText = `${slash ? "/" : ""}${choice.value} ${choice.detail ?? ""}`.trim();
        return item;
      });
    } catch (error) {
      logError("Loading suggestions from GitHub failed", error);
      void vscode.window.showWarningMessage(
        vscode.l10n.t("Could not load suggestions from {0}: {1}", repoLabel(repo), error instanceof Error ? error.message : String(error)),
      );
      return undefined;
    }
  };

  /** **Pick a value…** ("/" in the draft): a list from GitHub for one field, written into its line. */
  const pickField = async (arg?: unknown, wanted?: unknown): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    const uri = arg instanceof vscode.Uri ? arg : editor?.document.uri;
    if (!uri || !stateOf(uri)) {
      return;
    }
    const document = await vscode.workspace.openTextDocument(uri);
    let key = typeof wanted === "string" ? wanted : undefined;
    if (!key && editor && editor.document.uri.toString() === uri.toString()) {
      const here = fieldAt(document.lineAt(editor.selection.active.line).text);
      key = here && editor.selection.active.line > 0 && PICKABLE.includes(here.key) ? here.key : undefined;
    }
    if (!key) {
      const picked = await vscode.window.showQuickPick(
        DRAFT_FIELDS.filter((field) => PICKABLE.includes(field.key)).map((field) => ({ label: field.name, description: field.hint, key: field.key })),
        { placeHolder: vscode.l10n.t("Field to fill") },
      );
      key = picked?.key;
    }
    const fieldInfo = DRAFT_FIELDS.find((field) => field.key === key);
    if (!key || !fieldInfo) {
      return;
    }
    const repo = repoFromText(headerValue(document, "repository"));
    if (!repo) {
      void vscode.window.showWarningMessage(vscode.l10n.t("Set the Repository line first, for example owner/name."));
      return;
    }
    const client = await suggestionClient(repo, key === "project" || key === "status", true);
    if (!client) {
      return;
    }
    let choices: Choice[];
    try {
      choices = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: vscode.l10n.t("Loading from GitHub…") },
        () => choicesFor(key as string, client, repo, document),
      );
    } catch (error) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("Could not load suggestions from {0}: {1}", repoLabel(repo), error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    if (choices.length === 0) {
      void vscode.window.showInformationMessage(
        key === "status" ? vscode.l10n.t("Set Projects first") : vscode.l10n.t("GitHub has nothing to offer for {0}.", fieldInfo.name),
      );
      return;
    }
    const lineNumber = headerLine(document, key);
    const lineText = lineNumber >= 0 ? document.lineAt(lineNumber).text : "";
    const field = lineNumber >= 0 ? fieldAt(lineText) : undefined;
    const current = field ? lineText.slice(field.valueStart).split(",").map((value) => value.trim().replace(/^@/, "").toLowerCase()) : [];
    const many = key === "labels" || key === "assignees";
    const items = choices.map((choice) => ({
      label: choice.value,
      description: choice.detail,
      detail: choice.color,
      picked: current.includes(choice.value.toLowerCase()),
    }));
    let values: string[] | undefined;
    if (many) {
      const picked = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: fieldInfo.name });
      values = picked?.map((item) => item.label);
    } else {
      const picked = await vscode.window.showQuickPick(items, { placeHolder: fieldInfo.name });
      values = picked ? [picked.label] : undefined;
    }
    if (!values) {
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    if (field && lineNumber >= 0) {
      edit.replace(uri, new vscode.Range(lineNumber, field.valueStart, lineNumber, lineText.length), values.join(", "));
    } else {
      edit.insert(uri, new vscode.Position(1, 0), `${fieldInfo.name}: ${values.join(", ")}\n`);
    }
    // Remove a "/" left on the line the picker was opened from.
    if (editor && editor.document.uri.toString() === uri.toString()) {
      const at = editor.selection.active;
      const before = document.lineAt(at.line).text.slice(0, at.character);
      if (at.line !== lineNumber && before.trim() === "/") {
        edit.delete(uri, new vscode.Range(at.line, before.lastIndexOf("/"), at.line, at.character));
      }
    }
    await vscode.workspace.applyEdit(edit);
  };

  disposables.push(
    vscode.commands.registerCommand("todoforge.github.createFromDraft", submit),
    vscode.commands.registerCommand("todoforge.github.cancelDraft", cancel),
    vscode.commands.registerCommand("todoforge.github.pickField", (arg?: unknown, key?: unknown) =>
      pickField(arg, key).catch((error: unknown) => logError("Picking a draft value failed", error)),
    ),
    vscode.commands.registerCommand("todoforge.github.signInForSuggestions", async (repository: string, project: boolean) => {
      const repo = repoFromText(repository);
      if (repo && (await suggestionClient(repo, project, true))) {
        await vscode.commands.executeCommand("editor.action.triggerSuggest");
      }
    }),
    vscode.languages.registerCompletionItemProvider({ scheme: "file", pattern: `**/${DRAFT_FILE}` }, {
      provideCompletionItems: (document, position) => suggestions(document, position),
    }, ",", " ", ":", "/"),
    vscode.languages.registerCodeLensProvider({ scheme: "file", pattern: `**/${DRAFT_FILE}` }, {
      onDidChangeCodeLenses: lensEmitter.event,
      provideCodeLenses: (document) => {
        const state = stateOf(document.uri);
        if (!state) {
          return [];
        }
        const repo = repoFromText(headerValue(document, "repository"));
        const range = new vscode.Range(0, 0, 0, 0);
        const count = state.multi ? parseDraft(document.getText(), true).fields.subIssues?.filter((item) => item.included).length ?? 0 : 0;
        const title = repo
          ? count > 0
            ? vscode.l10n.t("$(github) Create Issue with {0} sub-issues in {1}", count, repoLabel(repo))
            : vscode.l10n.t("$(github) Create Issue in {0}", repoLabel(repo))
          : vscode.l10n.t("$(github) Create Issue");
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
      lensEmitter.fire();
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const state = stateOf(document.uri);
      if (state && !state.busy) {
        remove(state);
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
      clients.clear();
      for (const disposable of disposables) {
        disposable.dispose();
      }
    },
  };
};
