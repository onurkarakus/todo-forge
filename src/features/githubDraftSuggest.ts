import * as vscode from "vscode";

import {
  clientFor,
  describeError,
  ownerProjects,
  projectFor,
  quietClientFor,
  repoAssignees,
  repoLabels,
  repoMilestones,
} from "./githubSession";

import { logError } from "../logger";
import { parseRepositorySetting, repoLabel, type GitHubRepo } from "../utils/github";
import { parseProject, type GitHubClient } from "../utils/githubApi";
import { DRAFT_FIELDS, fieldAt, isFieldMenu, isListField, PICKABLE, valueRange, valuesOn, type DraftField } from "../utils/issueDraft";

/**
 * Values from GitHub in the `NewIssue.md` draft: suggestions while typing on
 * the Assignees, Labels, Milestone, Projects and Status lines, and a picker
 * opened with "/".
 * Suggestions only use a sign-in VS Code already has; they never ask for one.
 */

interface Choice {
  value: string;
  detail?: string;
  /** `#rrggbb`, shown as a swatch for labels. */
  color?: string;
}

/** Field lines sit right under the title. */
const FIELD_SCAN_LINES = 12;

const fieldLine = (document: vscode.TextDocument, key: DraftField): number => {
  const limit = Math.min(document.lineCount, FIELD_SCAN_LINES);
  for (let line = 1; line < limit; line += 1) {
    if (fieldAt(document.lineAt(line).text)?.key === key) {
      return line;
    }
  }
  return -1;
};

const lineValue = (document: vscode.TextDocument, key: DraftField): string => {
  const line = fieldLine(document, key);
  if (line < 0) {
    return "";
  }
  const text = document.lineAt(line).text;
  return text.slice(fieldAt(text)?.valueStart ?? text.length).trim();
};

const draftRepo = (document: vscode.TextDocument): GitHubRepo | undefined => parseRepositorySetting(lineValue(document, "repository"));

/** Projects and Status need the `project` scope. */
const needsProject = (key: DraftField): boolean => key === "project" || key === "status";

const choicesFor = async (key: DraftField, client: GitHubClient, repo: GitHubRepo, document: vscode.TextDocument): Promise<Choice[]> => {
  switch (key) {
    case "labels":
      return (await repoLabels(client, repo)).map((label) => ({
        value: label.name,
        detail: label.description || undefined,
        color: /^[0-9a-f]{6}$/i.test(label.color) ? `#${label.color}` : undefined,
      }));
    case "assignees":
      return (await repoAssignees(client, repo)).map((login) => ({ value: login }));
    case "milestone":
      return (await repoMilestones(client, repo))
        .filter((milestone) => milestone.open)
        .map((milestone) => ({ value: milestone.title, detail: vscode.l10n.t("Milestone #{0}", milestone.number) }));
    case "project":
      return (await ownerProjects(client, repo)).map((project) => ({ value: `${repo.owner}/${project.number}`, detail: project.title }));
    case "status": {
      const value = lineValue(document, "project");
      if (!parseProject(value)) {
        return [];
      }
      const project = await projectFor(client, repo, value);
      return (project.status?.options ?? []).map((option) => ({ value: option.name, detail: project.title }));
    }
    default:
      return [];
  }
};

const kindOf = (key: DraftField): vscode.CompletionItemKind => {
  switch (key) {
    case "labels":
      return vscode.CompletionItemKind.Color;
    case "assignees":
      return vscode.CompletionItemKind.User;
    case "project":
      return vscode.CompletionItemKind.Module;
    case "status":
      return vscode.CompletionItemKind.EnumMember;
    default:
      return vscode.CompletionItemKind.Event;
  }
};

const pickableFields = (): (typeof DRAFT_FIELDS)[number][] => DRAFT_FIELDS.filter((field) => PICKABLE.includes(field.key));

export const registerDraftSuggestions = (selector: vscode.DocumentSelector, isDraft: (uri: vscode.Uri) => boolean): vscode.Disposable[] => {
  /** One client per repository while VS Code runs; dropped when GitHub refuses it. */
  const clients = new Map<string, GitHubClient>();
  const keyOf = (repo: GitHubRepo, project: boolean): string => `${repo.base}/${repo.owner}/${repo.name}|${project}`.toLowerCase();

  const clientOf = async (repo: GitHubRepo, ask: boolean, project: boolean): Promise<GitHubClient | undefined> => {
    const hit = clients.get(keyOf(repo, project));
    if (hit) {
      return hit;
    }
    const client = ask ? await clientFor(repo, { project }) : await quietClientFor(repo, project);
    if (client) {
      clients.set(keyOf(repo, project), client);
    }
    return client;
  };

  /** "/" alone at the start of a line: one entry per field, each opening the picker. */
  const fieldMenu = (document: vscode.TextDocument, position: vscode.Position): vscode.CompletionItem[] =>
    pickableFields().map((field, index) => {
      const item = new vscode.CompletionItem(`/${field.name}`, vscode.CompletionItemKind.Field);
      item.detail = field.hint;
      item.insertText = "";
      item.sortText = String(index).padStart(2, "0");
      item.range = new vscode.Range(position.line, position.character - 1, position.line, position.character);
      item.command = { command: "todoforge.github.pickField", title: "", arguments: [document.uri, field.key] };
      return item;
    });

  const suggestions = async (document: vscode.TextDocument, position: vscode.Position): Promise<vscode.CompletionItem[] | undefined> => {
    if (!isDraft(document.uri) || position.line === 0) {
      return undefined;
    }
    const text = document.lineAt(position.line).text;
    const field = fieldAt(text);
    if (!field) {
      return isFieldMenu(text.slice(0, position.character)) ? fieldMenu(document, position) : undefined;
    }
    if (position.character < field.valueStart || !PICKABLE.includes(field.key)) {
      return undefined;
    }
    const repo = draftRepo(document);
    if (!repo) {
      return undefined;
    }
    const project = needsProject(field.key);
    const client = await clientOf(repo, false, project);
    if (!client) {
      const item = new vscode.CompletionItem(vscode.l10n.t("Sign In to GitHub for Suggestions…"), vscode.CompletionItemKind.Event);
      item.insertText = "";
      item.filterText = text.slice(field.valueStart);
      item.command = { command: "todoforge.github.signInForSuggestions", title: "", arguments: [document.uri, project] };
      return [item];
    }
    const { start, end } = valueRange(text, position.character, isListField(field.key), field.valueStart);
    const range = new vscode.Range(position.line, start, position.line, end);
    // A "/" typed in the value opens the same list and is replaced by the pick.
    const slash = text.slice(start, end).startsWith("/");
    let choices: Choice[];
    try {
      choices = await choicesFor(field.key, client, repo, document);
    } catch (error) {
      clients.delete(keyOf(repo, project));
      logError(`Loading ${field.key} from GitHub for suggestions failed`, error);
      return undefined;
    }
    if (choices.length === 0 && field.key === "status" && !parseProject(lineValue(document, "project"))) {
      const item = new vscode.CompletionItem(vscode.l10n.t("Set Projects first"), vscode.CompletionItemKind.Text);
      item.insertText = "";
      return [item];
    }
    return choices.map((choice, index) => {
      const item = new vscode.CompletionItem(choice.value, kindOf(field.key));
      item.range = range;
      item.detail = choice.detail;
      item.documentation = choice.color;
      item.sortText = String(index).padStart(4, "0");
      item.filterText = `${slash ? "/" : ""}${choice.value}`;
      return item;
    });
  };

  /** **Pick Issue Field Value…**: a list from GitHub for one field, written into its line. */
  const pickField = async (arg?: unknown, wanted?: unknown): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    const uri = arg instanceof vscode.Uri ? arg : editor?.document.uri;
    if (!uri || !isDraft(uri)) {
      return;
    }
    const document = await vscode.workspace.openTextDocument(uri);
    const onEditor = editor !== undefined && editor.document.uri.toString() === uri.toString();
    let key = typeof wanted === "string" && PICKABLE.includes(wanted as DraftField) ? (wanted as DraftField) : undefined;
    if (!key && onEditor && editor.selection.active.line > 0) {
      const here = fieldAt(document.lineAt(editor.selection.active.line).text)?.key;
      key = here && PICKABLE.includes(here) ? here : undefined;
    }
    if (!key) {
      const picked = await vscode.window.showQuickPick(
        pickableFields().map((field) => ({ label: field.name, description: field.hint, key: field.key })),
        { placeHolder: vscode.l10n.t("Field to fill") },
      );
      key = picked?.key;
    }
    const info = DRAFT_FIELDS.find((field) => field.key === key);
    if (!key || !info) {
      return;
    }
    const repo = draftRepo(document);
    if (!repo) {
      void vscode.window.showWarningMessage(vscode.l10n.t("Set the Repository line first, for example owner/name."));
      return;
    }
    const project = needsProject(key);
    const client = await clientOf(repo, true, project);
    if (!client) {
      return;
    }
    let choices: Choice[];
    try {
      const field = key;
      choices = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: vscode.l10n.t("Loading from GitHub…") },
        () => choicesFor(field, client, repo, document),
      );
    } catch (error) {
      clients.delete(keyOf(repo, project));
      logError(`Loading ${key} from GitHub failed`, error);
      void vscode.window.showWarningMessage(describeError(error, repo));
      return;
    }
    if (choices.length === 0) {
      void vscode.window.showInformationMessage(
        key === "status" && !parseProject(lineValue(document, "project"))
          ? vscode.l10n.t("Set Projects first")
          : vscode.l10n.t("{0} has no {1} to pick from.", repoLabel(repo), info.name),
      );
      return;
    }
    const lineNumber = fieldLine(document, key);
    const lineText = lineNumber >= 0 ? document.lineAt(lineNumber).text : "";
    const current = valuesOn(lineText);
    const items = choices.map((choice) => ({
      label: choice.value,
      description: choice.detail,
      detail: choice.color,
      picked: current.includes(choice.value.toLowerCase()),
    }));
    let values: string[] | undefined;
    if (isListField(key)) {
      const picked = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: info.name });
      values = picked?.map((item) => item.label);
    } else {
      const picked = await vscode.window.showQuickPick(items, { placeHolder: info.name });
      values = picked ? [picked.label] : undefined;
    }
    if (!values) {
      return;
    }
    // Values on the line that GitHub did not list (typed by hand) stay.
    if (isListField(key) && lineNumber >= 0) {
      const listed = new Set(choices.map((choice) => choice.value.toLowerCase()));
      const field = fieldAt(lineText);
      const typed = (field ? lineText.slice(field.valueStart) : "")
        .split(",")
        .map((value) => value.trim().replace(/^@/, ""))
        .filter((value) => value && !listed.has(value.toLowerCase()));
      values = [...typed, ...values];
    }
    const edit = new vscode.WorkspaceEdit();
    const field = lineNumber >= 0 ? fieldAt(lineText) : undefined;
    if (field) {
      edit.replace(uri, new vscode.Range(lineNumber, field.valueStart, lineNumber, lineText.length), values.join(", "));
    } else {
      edit.insert(uri, new vscode.Position(1, 0), `${info.name}: ${values.join(", ")}\n`);
    }
    // A "/" left on the line the picker was opened from goes away.
    if (onEditor) {
      const at = editor.selection.active;
      const before = document.lineAt(at.line).text.slice(0, at.character);
      if (at.line !== lineNumber && isFieldMenu(before)) {
        edit.delete(uri, new vscode.Range(at.line, before.lastIndexOf("/"), at.line, at.character));
      }
    }
    await vscode.workspace.applyEdit(edit);
  };

  const signIn = async (arg?: unknown, project?: unknown): Promise<void> => {
    const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
    if (!uri || !isDraft(uri)) {
      return;
    }
    const repo = draftRepo(await vscode.workspace.openTextDocument(uri));
    if (repo && (await clientOf(repo, true, project === true))) {
      await vscode.commands.executeCommand("editor.action.triggerSuggest");
    }
  };

  return [
    vscode.commands.registerCommand("todoforge.github.pickField", (arg?: unknown, key?: unknown) =>
      pickField(arg, key).catch((error: unknown) => logError("Picking a draft value failed", error)),
    ),
    vscode.commands.registerCommand("todoforge.github.signInForSuggestions", (arg?: unknown, project?: unknown) =>
      signIn(arg, project).catch((error: unknown) => logError("Signing in for suggestions failed", error)),
    ),
    vscode.languages.registerCompletionItemProvider(selector, { provideCompletionItems: suggestions }, ",", " ", ":", "/"),
    { dispose: () => clients.clear() },
  ];
};
