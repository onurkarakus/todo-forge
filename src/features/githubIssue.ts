import * as vscode from "vscode";

import { documentOf } from "./notebooks";

import { updateSetting } from "../config/settings";
import type { GitContext, IssueFacts } from "../git/gitContext";
import { logError } from "../logger";
import { insertIssueNumber } from "../syntax/ticketLink";
import type { TodoMatch } from "../types";
import {
  issueUrlFor,
  parseIssueNumber,
  parseRepositorySetting,
  pickGitHubRepo,
  repoLabel,
  ticketTemplate,
  type GitHubRepo,
  type IssueItem,
} from "../utils/github";

/**
 * Opens GitHub's "New issue" form in the browser, filled from one or more
 * TODOs, then offers to write the new issue number into the TODO comments.
 * TodoForge sends nothing to GitHub and needs no sign-in: the user reviews and
 * submits the form on github.com.
 */
export interface IssueDeps {
  git: GitContext;
  ticketUrl: () => string;
}

/**
 * `vscode.Uri.parse` decodes the query and `Uri.toString` encodes `&` and `=`
 * again, so an encoded issue body would reach GitHub broken. The extension
 * host also accepts the URL as a string and then opens it unchanged; the
 * public type only lists `Uri`, hence the cast.
 */
const openUrlAsIs = async (url: string): Promise<boolean> => {
  try {
    return await vscode.env.openExternal(url as unknown as vscode.Uri);
  } catch (error) {
    logError("Opening the GitHub issue form failed", error);
    await vscode.env.clipboard.writeText(url);
    void vscode.window.showWarningMessage(
      vscode.l10n.t("TodoForge could not open the browser. The link to the filled GitHub issue form is on the clipboard."),
    );
    return false;
  }
};

const folderUriOf = (match: TodoMatch): vscode.Uri | undefined => {
  return match.workspaceFolder ? vscode.Uri.file(match.workspaceFolder) : undefined;
};

const sameRepo = (a: GitHubRepo, b: GitHubRepo): boolean => {
  return a.base === b.base && a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();
};

interface Target {
  repo: GitHubRepo;
  /** Whether the repository came from a local remote, so permalinks to its commits work. */
  fromRemote: boolean;
}

const targetFor = (match: TodoMatch, facts: IssueFacts | undefined): Target | "invalid" | undefined => {
  const config = vscode.workspace.getConfiguration("todoforge", folderUriOf(match));
  const configured = (config.get<string>("github.repository") ?? "").trim();
  const remote = pickGitHubRepo(facts?.remotes ?? []);
  if (configured) {
    const repo = parseRepositorySetting(configured);
    if (!repo) {
      return "invalid";
    }
    const fromRemote = (facts?.remotes ?? []).some((item) => {
      const parsed = pickGitHubRepo([item]);
      return parsed !== undefined && sameRepo(parsed, repo);
    });
    return { repo, fromRemote };
  }
  return remote ? { repo: remote, fromRemote: true } : undefined;
};

const itemOf = (match: TodoMatch, facts: IssueFacts | undefined, linkable: boolean): IssueItem => ({
  tag: match.kind === "markdown" ? "Checklist item" : match.tag,
  text: match.text,
  path: facts?.relativePath ?? match.relativePath,
  line: match.line + 1,
  cell: match.cell === undefined ? undefined : match.cell + 1,
  commit: linkable ? facts?.commit : undefined,
  owner: match.meta?.owner,
  due: match.meta?.due,
  priority: match.meta?.priority,
  labels: match.meta?.labels,
});

const commonFolder = (paths: readonly string[]): string => {
  const split = paths.map((value) => value.split("/").slice(0, -1));
  const first = split[0] ?? [];
  let length = first.length;
  for (const parts of split.slice(1)) {
    let index = 0;
    while (index < length && parts[index] === first[index]) {
      index += 1;
    }
    length = index;
  }
  return first.slice(0, length).join("/");
};

const showRepositoryHelp = async (message: string): Promise<void> => {
  const open = vscode.l10n.t("Open Setting");
  const choice = await vscode.window.showInformationMessage(message, open);
  if (choice === open) {
    await vscode.commands.executeCommand("workbench.action.openSettings", "todoforge.github.repository");
  }
};

/** Writes `#number` into every comment TODO. Returns how many carry it now. */
const linkIssue = async (matches: readonly TodoMatch[], number: number): Promise<number> => {
  const edit = new vscode.WorkspaceEdit();
  let changed = 0;
  let linked = 0;
  const seen = new Set<string>();
  for (const match of matches) {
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

const offerTicketUrl = async (repo: GitHubRepo, number: number, ticketUrl: string): Promise<void> => {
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

export const createGitHubIssue = async (deps: IssueDeps, matches: readonly TodoMatch[]): Promise<void> => {
  const first = matches[0];
  if (!first) {
    return;
  }
  let facts: Map<string, IssueFacts>;
  try {
    facts = await deps.git.issueFacts(matches);
  } catch (error) {
    logError("Reading git remotes failed", error);
    facts = new Map();
  }
  const target = targetFor(first, facts.get(first.id));
  if (target === "invalid") {
    await showRepositoryHelp(
      vscode.l10n.t("todoforge.github.repository should be owner/repo, or https://host/owner/repo for GitHub Enterprise."),
    );
    return;
  }
  if (!target) {
    await showRepositoryHelp(
      vscode.l10n.t("No GitHub remote found for this TODO. Set todoforge.github.repository, for example octo-org/octo-repo."),
    );
    return;
  }
  for (const match of matches.slice(1)) {
    const other = targetFor(match, facts.get(match.id));
    if (other === "invalid" || !other || !sameRepo(other.repo, target.repo)) {
      void vscode.window.showInformationMessage(vscode.l10n.t("Pick TODOs from one GitHub repository for an issue."));
      return;
    }
  }

  const items = matches.map((match) => itemOf(match, facts.get(match.id), target.fromRemote));
  let title: string | undefined;
  if (matches.length > 1) {
    const folder = commonFolder(items.map((item) => item.path));
    title = await vscode.window.showInputBox({
      prompt: vscode.l10n.t("Title of the issue for {0} TODOs", matches.length),
      value: folder ? vscode.l10n.t("TODOs in {0}", folder) : vscode.l10n.t("{0} TODOs", matches.length),
      ignoreFocusOut: true,
    });
    if (title === undefined) {
      return;
    }
    title = title.trim() || vscode.l10n.t("{0} TODOs", matches.length);
  }

  const config = vscode.workspace.getConfiguration("todoforge", folderUriOf(first));
  const labels = config.get<unknown>("github.labels");
  const project = config.get<string>("github.project") ?? "";
  const { url, included } = issueUrlFor(target.repo, items, {
    title,
    labels: Array.isArray(labels) ? labels.filter((label): label is string => typeof label === "string") : [],
    project,
  });
  const opened = await openUrlAsIs(url);
  if (!opened) {
    return;
  }
  if (included < items.length) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t("The issue lists {0} of {1} TODOs; a longer link would not open on GitHub.", included, items.length),
    );
  }

  if (!matches.some((match) => match.kind === "tag")) {
    return;
  }
  const typed = await vscode.window.showInputBox({
    prompt: vscode.l10n.t("After you submit the issue on GitHub, paste its number or URL to add it to the TODO. Press Escape to skip."),
    placeHolder: vscode.l10n.t("#12 or https://github.com/owner/repo/issues/12"),
    ignoreFocusOut: true,
    validateInput: (value) =>
      value.trim() === "" || parseIssueNumber(value) !== undefined ? undefined : vscode.l10n.t("Enter an issue number such as 12, #12 or the issue URL."),
  });
  const number = typed ? parseIssueNumber(typed) : undefined;
  if (number === undefined) {
    return;
  }
  const changed = await linkIssue(matches, number);
  if (changed === 0) {
    void vscode.window.showWarningMessage(vscode.l10n.t("TodoForge could not find that TODO where it was. Refresh and try again."));
    return;
  }
  await offerTicketUrl(target.repo, number, deps.ticketUrl());
};
