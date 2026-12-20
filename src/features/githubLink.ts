import * as vscode from "vscode";

import { documentOf } from "./notebooks";

import { updateSetting } from "../config/settings";
import { insertIssueNumber } from "../syntax/ticketLink";
import type { TodoMatch } from "../types";
import { repoLabel, ticketTemplate, type GitHubRepo } from "../utils/github";

/** Writes issue numbers into TODO comments, shared by the browser form and `api` mode. */

export interface IssueLink {
  match: TodoMatch;
  number: number;
}

/** Writes each `#number` into its comment TODO, in one edit. Returns how many TODOs carry their number now. */
export const linkIssues = async (links: readonly IssueLink[]): Promise<number> => {
  const edit = new vscode.WorkspaceEdit();
  let changed = 0;
  let linked = 0;
  const seen = new Set<string>();
  for (const { match, number } of links) {
    if (match.kind !== "tag") {
      continue;
    }
    const key = `${match.uri}#${match.cell ?? ""}:${match.line}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const document = await documentOf(match);
    if (match.line >= document.lineCount) {
      continue;
    }
    const line = document.lineAt(match.line);
    if (new RegExp(`#${number}(?!\\d)`).test(line.text.slice(match.column))) {
      linked += 1;
      continue;
    }
    const next = insertIssueNumber(line.text, match.column, match.tag, number);
    if (next !== undefined && next !== line.text) {
      edit.replace(document.uri, line.range, next);
      changed += 1;
    }
  }
  if (changed === 0) {
    return linked;
  }
  return (await vscode.workspace.applyEdit(edit)) ? changed + linked : linked;
};

/** Writes the same `#number` into every comment TODO. Returns how many carry it now. */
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
