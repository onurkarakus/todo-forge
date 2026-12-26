import { randomBytes } from "node:crypto";

import * as vscode from "vscode";

import { configuredProject } from "./githubProject";
import { clientFor, describeError } from "./githubSession";

import { logError } from "../logger";
import { todayIso } from "../syntax/metadata";
import { columnField, filterBoard, groupBoard, groupChoices, issueTarget, sameHostUrl, tableColumns, timelineModel, type BoardViewKind } from "../utils/board";
import { renderBoardContent, renderBoardPage, type BoardViewData } from "../utils/boardHtml";
import type { GitHubRepo } from "../utils/github";
import { parseProject, type Board } from "../utils/githubApi";
import { pageShell, renderMessage, type Strings } from "../utils/issueHtml";

/**
 * **Open GitHub Project Board**: a read-only view of a GitHub project
 * (Projects v2) as columns, a table or a timeline with date bars and a Today
 * line, with a filter and grouping by status, iteration or milestone. An issue opens in the
 * issue view; a pull request on GitHub. Read once when opened and again on
 * Refresh; filtering and switching views need no request.
 */

export interface ProjectBoardDeps {
  /** The repository and folder the board is for: the active file's folder, or the first one. */
  repoFor: () => Promise<{ repo: GitHubRepo; folder?: vscode.Uri } | undefined>;
  openIssue: (repo: GitHubRepo, number: number) => Promise<void>;
}

export const boardStrings = (): Strings => ({
  board: vscode.l10n.t("Board"),
  table: vscode.l10n.t("Table"),
  filter: vscode.l10n.t("Filter"),
  filterPlaceholder: vscode.l10n.t("Filter, for example status:Done label:bug -is:closed"),
  refresh: vscode.l10n.t("Refresh"),
  openOnGitHub: vscode.l10n.t("Open on GitHub"),
  noValue: vscode.l10n.t("No {0}"),
  allItems: vscode.l10n.t("All items"),
  title: vscode.l10n.t("Title"),
  assignees: vscode.l10n.t("Assignees"),
  labels: vscode.l10n.t("Labels"),
  showing: vscode.l10n.t("{0} of {1} items"),
  truncated: vscode.l10n.t("only the first 500 items were read"),
  nothingMatches: vscode.l10n.t("No item matches the filter."),
  open: vscode.l10n.t("Open"),
  closed: vscode.l10n.t("Closed"),
  merged: vscode.l10n.t("Merged"),
  draft: vscode.l10n.t("Draft"),
  timelineView: vscode.l10n.t("Timeline"),
  groupBy: vscode.l10n.t("Group by"),
  noGrouping: vscode.l10n.t("No grouping"),
  milestone: vscode.l10n.t("Milestone"),
  today: vscode.l10n.t("Today"),
  noDates: vscode.l10n.t('No item has a date. Add date fields such as "Start date" and "Target date", or an iteration, to the project to see a timeline.'),
  datesFrom: vscode.l10n.t("Dates from:"),
  undated: vscode.l10n.t("{0} items without a date are not shown."),
});

/** Short month names in VS Code's language, with the year. */
const monthName = (): ((month: number, year: number) => string) => {
  const format = new Intl.DateTimeFormat(vscode.env.language, { month: "short", year: "numeric", timeZone: "UTC" });
  return (month, year) => format.format(new Date(Date.UTC(year, month, 1)));
};

const nonce = (): string => randomBytes(16).toString("base64");

export const createProjectBoard = (deps: ProjectBoardDeps): { show: () => Promise<void> } & vscode.Disposable => {
  let panel: vscode.WebviewPanel | undefined;
  let board: Board | undefined;
  let repo: GitHubRepo | undefined;
  let project: { owner: string; number: number } | undefined;
  let view: BoardViewKind = "board";
  let filter = "";
  /** Undefined until the project is read: then Status, as on GitHub. */
  let groupBy: string | undefined;
  let error: string | undefined;

  const model = (): BoardViewData => {
    const fields = board?.fields ?? [];
    const items = board?.items ?? [];
    const shown = filterBoard(items, filter);
    const choices = groupChoices(fields);
    if (groupBy === undefined || !choices.includes(groupBy)) {
      groupBy = columnField(fields) ?? "none";
    }
    return {
      title: board?.title || (project ? `${project.owner}/${project.number}` : ""),
      url: board?.url ?? "",
      view,
      filter,
      groupBy,
      groupChoices: choices,
      groups: groupBoard(shown, groupBy, fields),
      timeline: view === "timeline" ? timelineModel(shown, fields, todayIso(), monthName()) : undefined,
      columns: tableColumns(fields),
      total: items.length,
      shown: shown.length,
      truncated: board?.truncated ?? false,
      error,
    };
  };

  const paint = (body: string): void => {
    if (panel) {
      panel.webview.html = pageShell({ nonce: nonce(), cspSource: panel.webview.cspSource, title: board?.title ?? "", body });
    }
  };

  const paintPage = (): void => paint(renderBoardPage(model(), boardStrings()));

  const load = async (): Promise<void> => {
    if (!repo || !project) {
      return;
    }
    const client = await clientFor(repo, { project: true });
    if (!client) {
      paint(renderMessage(vscode.l10n.t("Sign in to GitHub with project access to see the board."), { action: "refresh", label: vscode.l10n.t("Sign In") }));
      return;
    }
    try {
      const target = project;
      board = await client.board(target.owner, target.number);
      error = undefined;
      if (panel && board.title) {
        panel.title = board.title;
      }
    } catch (reason) {
      logError("Loading the project board failed", reason);
      error = describeError(reason, repo);
    }
    paintPage();
  };

  const pickProject = async (folder: vscode.Uri | undefined, target: GitHubRepo): Promise<{ owner: string; number: number } | undefined> => {
    const configured = parseProject(configuredProject(folder));
    if (configured) {
      return configured;
    }
    const client = await clientFor(target, { project: true });
    if (!client) {
      return undefined;
    }
    const projects = await client.listProjects(target.owner).catch((reason: unknown) => {
      void vscode.window.showErrorMessage(describeError(reason, target));
      return undefined;
    });
    if (!projects) {
      return undefined;
    }
    if (projects.length === 0) {
      const open = vscode.l10n.t("Open Setting");
      const choice = await vscode.window.showInformationMessage(
        vscode.l10n.t("No open project found for {0}. Set todoforge.github.project to owner/number.", target.owner),
        open,
      );
      if (choice === open) {
        await vscode.commands.executeCommand("workbench.action.openSettings", "todoforge.github.project");
      }
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      projects.map((item) => ({ label: item.title, description: `${target.owner}/${item.number}`, number: item.number })),
      { title: vscode.l10n.t("Open which project?"), placeHolder: vscode.l10n.t("Set todoforge.github.project to skip this question.") },
    );
    return picked ? { owner: target.owner, number: picked.number } : undefined;
  };

  const onMessage = async (message: { type?: unknown; value?: unknown; text?: unknown }): Promise<void> => {
    const value = typeof message.value === "string" ? message.value : "";
    switch (message.type) {
      case "tab":
        if (value === "board" || value === "table" || value === "timeline") {
          view = value;
          paintPage();
        }
        break;
      case "filter":
        filter = typeof message.text === "string" ? message.text : "";
        void panel?.webview.postMessage({ type: "content", html: renderBoardContent(model(), boardStrings()) });
        break;
      case "group":
        groupBy = value || "none";
        void panel?.webview.postMessage({ type: "content", html: renderBoardContent(model(), boardStrings()) });
        break;
      case "refresh":
        await load();
        break;
      case "open": {
        const target = repo ? issueTarget(value, repo) : undefined;
        if (target) {
          await deps.openIssue(target.repo, target.number);
        }
        break;
      }
      case "openUrl":
        if (repo && sameHostUrl(value, repo)) {
          await vscode.env.openExternal(vscode.Uri.parse(value));
        }
        break;
      default:
        // The page sends nothing else; anything more is ignored.
        break;
    }
    void panel?.webview.postMessage({ type: "busy", value: false });
  };

  const show = async (): Promise<void> => {
    const context = await deps.repoFor();
    if (!context) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("TodoForge could not tell the GitHub repository. Set todoforge.github.repository, for example owner/name."),
      );
      return;
    }
    const chosen = await pickProject(context.folder, context.repo);
    if (!chosen) {
      return;
    }
    repo = context.repo;
    const changed = !project || project.owner !== chosen.owner || project.number !== chosen.number;
    project = chosen;
    if (!panel) {
      panel = vscode.window.createWebviewPanel("todoforge.project", vscode.l10n.t("Project {0}/{1}", chosen.owner, chosen.number), vscode.ViewColumn.Active, {
        enableScripts: true,
        localResourceRoots: [],
        retainContextWhenHidden: true,
        enableFindWidget: true,
      });
      panel.onDidDispose(() => {
        panel = undefined;
        board = undefined;
        project = undefined;
      });
      panel.webview.onDidReceiveMessage((message: unknown) => {
        if (message && typeof message === "object") {
          onMessage(message as { type?: unknown; value?: unknown; text?: unknown }).catch((reason: unknown) => logError("Project board action failed", reason));
        }
      });
    } else {
      panel.reveal();
    }
    if (changed || !board) {
      board = undefined;
      filter = "";
      groupBy = undefined;
      paint(renderMessage(vscode.l10n.t("Loading the project…"), undefined));
      await load();
    }
  };

  return {
    show,
    dispose: () => panel?.dispose(),
  };
};
