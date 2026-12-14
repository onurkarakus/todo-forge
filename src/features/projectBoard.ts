import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

import { configuredProject } from "./githubCreate";
import { clientFor, describeError } from "./githubSession";

import { logError } from "../logger";
import { todayIso } from "../syntax/metadata";
import { filterBoard, groupBoard, groupChoices, timelineModel, type BoardViewKind } from "../utils/board";
import { parseRepositorySetting, type GitHubRepo } from "../utils/github";
import { parseProject, type Board } from "../utils/githubApi";
import { pageShell, renderBoardContent, renderBoardPage, type BoardViewData, type Strings } from "../utils/githubHtml";

/**
 * A read-only view of a GitHub project (Projects v2): board columns, a table
 * and a timeline with date bars and a Today line, with a filter and grouping.
 * Clicking an issue opens it in the in-editor issue view.
 */

export interface ProjectBoardDeps {
  /** The repository of the current workspace folder, for sign-in and for opening issues. */
  repoFor: () => Promise<{ repo: GitHubRepo; folder?: vscode.Uri } | undefined>;
  openIssue: (repo: GitHubRepo, number: number) => Promise<void>;
}

const boardStrings = (): Strings => ({
  board: vscode.l10n.t("Board"),
  table: vscode.l10n.t("Table"),
  timelineView: vscode.l10n.t("Timeline"),
  filter: vscode.l10n.t("Filter"),
  filterPlaceholder: vscode.l10n.t("Filter, for example status:Done label:bug -is:closed"),
  groupBy: vscode.l10n.t("Group by"),
  noGrouping: vscode.l10n.t("No grouping"),
  milestone: vscode.l10n.t("Milestone"),
  refresh: vscode.l10n.t("Refresh"),
  openOnGitHub: vscode.l10n.t("Open on GitHub"),
  /** "{0}" is the field name, for the group of items without a value. */
  noValue: vscode.l10n.t("No {0}"),
  allItems: vscode.l10n.t("All items"),
  title: vscode.l10n.t("Title"),
  assignees: vscode.l10n.t("Assignees"),
  labels: vscode.l10n.t("Labels"),
  today: vscode.l10n.t("Today"),
  noDates: vscode.l10n.t("No item has a date. Add a date field such as \"Start date\" or \"Target date\" to the project to see a timeline."),
  datesFrom: vscode.l10n.t("Dates from:"),
  undated: vscode.l10n.t("Items without a date"),
  showing: vscode.l10n.t("Showing"),
  truncated: vscode.l10n.t("only the first 500 items were read"),
});

const MONTHS = (): string[] => {
  const format = new Intl.DateTimeFormat(vscode.env.language, { month: "short", timeZone: "UTC" });
  return Array.from({ length: 12 }, (_, month) => format.format(new Date(Date.UTC(2026, month, 1))));
};

export const createProjectBoard = (deps: ProjectBoardDeps): { show: () => Promise<void> } & vscode.Disposable => {
  let panel: vscode.WebviewPanel | undefined;
  let board: Board | undefined;
  let repo: GitHubRepo | undefined;
  let project: { owner: string; number: number } | undefined;
  let view: BoardViewKind = "board";
  let filter = "";
  let groupBy = "";
  let error: string | undefined;

  const model = (): BoardViewData => {
    const fields = board?.fields ?? [];
    const choices = groupChoices(fields);
    if (!choices.includes(groupBy)) {
      groupBy = choices[0] ?? "none";
    }
    const items = board?.items ?? [];
    const shown = filterBoard(items, filter);
    const groups = groupBoard(shown, groupBy, fields);
    const months = MONTHS();
    return {
      title: board?.title || (project ? `${project.owner}/${project.number}` : ""),
      url: board?.url ?? "",
      view,
      filter,
      groupBy,
      groupChoices: choices,
      groups,
      columns: fields.filter((field) => field.type !== "other" && !["title", "assignees", "labels", "repository", "milestone", "linked pull requests", "reviewers", "parent issue", "sub-issues progress"].includes(field.name.toLowerCase())).map((field) => field.name),
      timeline: view === "timeline" ? timelineModel(shown, fields, todayIso(), (month, year) => `${months[month] ?? ""} ${year}`) : undefined,
      total: items.length,
      shown: shown.length,
      truncated: board?.truncated ?? false,
      error,
    };
  };

  const paintPage = (): void => {
    if (!panel) {
      return;
    }
    panel.webview.html = pageShell({
      nonce: randomBytes(16).toString("base64"),
      cspSource: panel.webview.cspSource,
      title: board?.title ?? "",
      body: renderBoardPage(model(), boardStrings()),
    });
  };

  const paintContent = (): void => {
    void panel?.webview.postMessage({ type: "html", target: "root", html: renderBoardContent(model(), boardStrings()) });
  };

  const load = async (): Promise<void> => {
    if (!repo || !project) {
      return;
    }
    const client = await clientFor(repo, { project: true });
    if (!client) {
      error = vscode.l10n.t("Sign in to GitHub with project access to see the board.");
      paintPage();
      return;
    }
    try {
      board = await vscode.window.withProgress({ location: { viewId: "todoforge.tree" } }, () => client.board(project?.owner ?? "", project?.number ?? 0));
      error = undefined;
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
      return [];
    });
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

  const onMessage = async (message: { type?: string; value?: string; text?: string; view?: string }): Promise<void> => {
    switch (message.type) {
      case "tab":
        if (message.view === "board" || message.view === "table" || message.view === "timeline") {
          view = message.view;
          paintPage();
        }
        return;
      case "filter":
        filter = typeof message.text === "string" ? message.text : "";
        paintContent();
        return;
      case "group":
        groupBy = message.value ?? "none";
        paintContent();
        return;
      case "refresh":
        await load();
        return;
      case "open": {
        const found = /^(.+)#(\d+)$/.exec(message.value ?? "");
        if (found && repo) {
          const target = parseRepositorySetting(repo.base === "https://github.com" ? found[1] ?? "" : `${repo.base}/${found[1] ?? ""}`);
          if (target) {
            await deps.openIssue(target, Number(found[2]));
          }
        }
        return;
      }
      case "openUrl":
        if (message.value && /^https:\/\//.test(message.value)) {
          await vscode.env.openExternal(vscode.Uri.parse(message.value));
        }
        return;
      default:
        return;
    }
  };

  const show = async (): Promise<void> => {
    const context = await deps.repoFor();
    if (!context) {
      void vscode.window.showInformationMessage(vscode.l10n.t("No GitHub repository found. Set todoforge.github.repository or open a folder with a GitHub remote."));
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
      });
      panel.webview.onDidReceiveMessage((message: unknown) => {
        if (message && typeof message === "object") {
          onMessage(message as { type?: string }).catch((reason: unknown) => logError("Project board action failed", reason));
        }
      });
    } else {
      panel.reveal();
    }
    if (changed || !board) {
      panel.webview.html = pageShell({
        nonce: randomBytes(16).toString("base64"),
        cspSource: panel.webview.cspSource,
        title: "",
        body: `<p class="muted">${vscode.l10n.t("Loading the project…")}</p>`,
      });
      await load();
      if (board) {
        panel.title = board.title;
      }
    }
  };

  return {
    show,
    dispose: () => panel?.dispose(),
  };
};
