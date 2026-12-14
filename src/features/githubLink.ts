import * as vscode from "vscode";

import { documentOf } from "./notebooks";

import { updateSetting } from "../config/settings";
import { insertIssueNumber } from "../syntax/ticketLink";
import type { TodoMatch } from "../types";
import { repoLabel, ticketTemplate, type GitHubRepo } from "../utils/github";

/** Writes issue numbers into TODO comments, in one workspace edit. */

export interface IssueLink {
  match: TodoMatch;
  number: number;
}

/** Writes `#number` into each comment TODO. Returns how many carry their number now. */
export const linkIssues = async (links: readonly IssueLink[]): Promise<number> => {
  const edit = new vscode.WorkspaceEdit();
  let changed = 0;
  let linked = 0;
  const seen = new Set<string>();
  const lines = new Map<string, { uri: vscode.Uri; range: vscode.Range; text: string }>();
  for (const { match, number } of links) {
    if (match.kind !== "tag") {
      continue;
    }
    const key = `${match.uri}#${match.cell ?? ""}:${match.line}:${number}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const document = await documentOf(match);
    if (match.line >= document.lineCount) {
      continue;
    }
    const lineKey = `${document.uri.toString()}:${match.line}`;
    const current = lines.get(lineKey) ?? { uri: document.uri, range: document.lineAt(match.line).range, text: document.lineAt(match.line).text };
    if (new RegExp(`#${number}(?!\\d)`).test(current.text.slice(match.column))) {
      linked += 1;
      continue;
    }
    const next = insertIssueNumber(current.text, match.column, match.tag, number);
    if (next !== undefined && next !== current.text) {
      lines.set(lineKey, { ...current, text: next });
      changed += 1;
    }
  }
  if (changed === 0) {
    return linked;
  }
  for (const line of lines.values()) {
    edit.replace(line.uri, line.range, line.text);
  }
  return (await vscode.workspace.applyEdit(edit)) ? changed + linked : linked;
};

/** Writes `#number` into every comment TODO. Returns how many carry it now. */
export const linkIssue = (matches: readonly TodoMatch[], number: number): Promise<number> =>
  linkIssues(matches.map((match) => ({ match, number })));

export const offerTicketUrl = async (repo: GitHubRepo, number: number, ticketUrl: string): Promise<void> => {
  if (ticketUrl.trim()) {
    return;
  }
  const yes = vscode.l10n.t("Make Links");
  const choice = await vscode.window.showInformationMessage(
    vscode.l10n.t("Turn #{0} and other issue numbers in TODOs into links to {1}?", number, repoLabel(repo)),
    yes,
  );
  if (choice === yes) {
    await updateSetting("general.ticketUrl", ticketTemplate(repo), vscode.ConfigurationTarget.Workspace);
  }
};

export interface LineEdit {
  match: TodoMatch;
  /** Returns the new line, or undefined to leave it. Gets the line with earlier edits already applied. */
  change: (line: string) => string | undefined;
}

/**
 * Applies line edits to TODO comments in one workspace edit. With `saveClean`,
 * files that had no unsaved changes before are saved afterwards, so a status
 * that came from GitHub does not leave the editor dirty; files with unsaved
 * work stay unsaved. Returns the TODOs that changed.
 */
export const applyLineEdits = async (edits: readonly LineEdit[], saveClean: boolean): Promise<TodoMatch[]> => {
  const lines = new Map<string, { document: vscode.TextDocument; range: vscode.Range; text: string; original: string }>();
  const changed: TodoMatch[] = [];
  for (const { match, change } of edits) {
    if (match.kind !== "tag") {
      continue;
    }
    let document: vscode.TextDocument;
    try {
      document = await documentOf(match);
    } catch {
      continue;
    }
    if (match.line >= document.lineCount) {
      continue;
    }
    const key = `${document.uri.toString()}:${match.line}`;
    const line = document.lineAt(match.line);
    const current = lines.get(key) ?? { document, range: line.range, text: line.text, original: line.text };
    const next = change(current.text);
    if (next !== undefined && next !== current.text) {
      lines.set(key, { ...current, text: next });
      changed.push(match);
    }
  }
  const pending = [...lines.values()].filter((line) => line.text !== line.original);
  if (pending.length === 0) {
    return [];
  }
  const clean = new Set(pending.filter((line) => !line.document.isDirty).map((line) => line.document));
  const edit = new vscode.WorkspaceEdit();
  for (const line of pending) {
    edit.replace(line.document.uri, line.range, line.text);
  }
  if (!(await vscode.workspace.applyEdit(edit))) {
    return [];
  }
  if (saveClean) {
    for (const document of clean) {
      await document.save();
    }
  }
  return changed;
};
