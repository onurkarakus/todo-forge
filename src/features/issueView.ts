import { randomBytes } from "node:crypto";

import * as vscode from "vscode";

import { clientFor, describeError } from "./githubSession";

import { logError } from "../logger";
import type { TodoMatch } from "../types";
import { repoLabel, type GitHubRepo } from "../utils/github";
import type { GitHubClient, IssueDetail } from "../utils/githubApi";
import { pageShell, renderIssueBody, renderMessage, type IssueViewData, type Strings } from "../utils/issueHtml";

/**
 * **View GitHub Issue**: the issue in an editor tab, read-only. Title, state,
 * description, timeline (comments, label and assignee changes, linked pull
 * requests) and a sidebar with assignees, labels, projects, milestone,
 * sub-issues and the TODOs that carry the number. Loaded only when opened,
 * and again only on Refresh.
 */

export interface IssueViewDeps {
  /** TODOs in the workspace that carry this issue number in this repository. */
  todosFor: (repo: GitHubRepo, number: number) => Promise<TodoMatch[]>;
  openTodo: (id: string) => Promise<void>;
}

export interface IssueViews extends vscode.Disposable {
  show: (repo: GitHubRepo, number: number) => Promise<void>;
}

export const issueViewStrings = (): Strings => ({
  open: vscode.l10n.t("Open"),
  closed: vscode.l10n.t("Closed"),
  notPlanned: vscode.l10n.t("Not planned"),
  openedBy: vscode.l10n.t("opened by"),
  comments: vscode.l10n.t("comments"),
  copyLink: vscode.l10n.t("Copy link"),
  openOnGitHub: vscode.l10n.t("Open on GitHub"),
  refresh: vscode.l10n.t("Refresh"),
  noDescription: vscode.l10n.t("No description."),
  commented: vscode.l10n.t("commented"),
  addedLabel: vscode.l10n.t("added the label"),
  removedLabel: vscode.l10n.t("removed the label"),
  assigned: vscode.l10n.t("assigned"),
  unassigned: vscode.l10n.t("unassigned"),
  milestoned: vscode.l10n.t("added this to the milestone"),
  demilestoned: vscode.l10n.t("removed this from the milestone"),
  renamed: vscode.l10n.t("changed the title"),
  closedIt: vscode.l10n.t("closed this"),
  reopenedIt: vscode.l10n.t("reopened this"),
  referenced: vscode.l10n.t("referenced this in commit"),
  mentioned: vscode.l10n.t("mentioned this in"),
  pullRequest: vscode.l10n.t("pull request"),
  issue: vscode.l10n.t("issue"),
  assignees: vscode.l10n.t("Assignees"),
  labels: vscode.l10n.t("Labels"),
  projects: vscode.l10n.t("Projects"),
  milestone: vscode.l10n.t("Milestone"),
  noneYet: vscode.l10n.t("None yet"),
  projectsNeedScope: vscode.l10n.t("Sign in with project access to see projects."),
  subIssues: vscode.l10n.t("Sub-issues"),
  parentIssue: vscode.l10n.t("Parent issue"),
  todosHere: vscode.l10n.t("TODOs in this workspace"),
});

interface OpenView {
  panel: vscode.WebviewPanel;
  repo: GitHubRepo;
  number: number;
  issue?: IssueDetail;
  client?: GitHubClient;
  loading: boolean;
}

const nonce = (): string => randomBytes(16).toString("base64");

export const createIssueViews = (deps: IssueViewDeps): IssueViews => {
  const views = new Map<string, OpenView>();
  const keyOf = (repo: GitHubRepo, number: number): string => `${repoLabel(repo).toLowerCase()}#${number}`;

  const paint = (view: OpenView, body: string): void => {
    view.panel.webview.html = pageShell({ nonce: nonce(), cspSource: view.panel.webview.cspSource, title: `#${view.number}`, body });
  };

  const load = async (view: OpenView): Promise<void> => {
    if (view.loading) {
      return;
    }
    view.loading = true;
    try {
      // Projects need the `project` scope; the issue itself does not, so it never waits on that.
      const client = view.client ?? (await clientFor(view.repo));
      if (!client) {
        paint(view, renderMessage(vscode.l10n.t("Sign in to GitHub to see this issue."), { action: "refresh", label: vscode.l10n.t("Sign In") }));
        return;
      }
      view.client = client;
      const issue = await client.getIssue(view.number);
      const [timeline, projects, todos] = await Promise.all([
        client.timeline(view.number).catch((reason: unknown) => {
          logError(`Reading the timeline of #${view.number} failed`, reason);
          return [];
        }),
        issue.nodeId
          ? client.issueProjects(issue.nodeId).catch((reason: unknown) => {
              logError(`Reading the projects of #${view.number} failed`, reason);
              return undefined;
            })
          : Promise.resolve(undefined),
        deps.todosFor(view.repo, view.number),
      ]);
      view.issue = issue;
      const data: IssueViewData = {
        issue,
        timeline,
        projects,
        todos: todos.map((match) => ({ id: match.id, label: `${match.tag}: ${match.text}`, where: `${match.relativePath}:${match.line + 1}` })),
      };
      view.panel.title = `#${issue.number} ${issue.title}`;
      paint(view, renderIssueBody(data, issueViewStrings()));
    } catch (reason) {
      logError(`Loading issue #${view.number} failed`, reason);
      paint(view, renderMessage(describeError(reason, view.repo), { action: "refresh", label: vscode.l10n.t("Refresh") }, true));
    } finally {
      view.loading = false;
    }
  };

  const onMessage = async (view: OpenView, message: { type?: unknown; value?: unknown }): Promise<void> => {
    switch (message.type) {
      case "refresh":
        await load(view);
        return;
      case "copyLink":
        if (view.issue?.url) {
          await vscode.env.clipboard.writeText(view.issue.url);
          vscode.window.setStatusBarMessage(`$(check) ${vscode.l10n.t("Copied the link to #{0}.", view.number)}`, 3000);
        }
        return;
      case "openOnGitHub":
        if (view.issue?.url) {
          await vscode.env.openExternal(vscode.Uri.parse(view.issue.url));
        }
        return;
      case "openIssue": {
        const number = Number(message.value);
        if (Number.isInteger(number) && number > 0) {
          await show(view.repo, number);
        }
        return;
      }
      case "openTodo":
        if (typeof message.value === "string") {
          await deps.openTodo(message.value);
        }
        return;
      default:
        // The page sends nothing else; anything more is ignored.
        return;
    }
  };

  const show = async (repo: GitHubRepo, number: number): Promise<void> => {
    const key = keyOf(repo, number);
    const existing = views.get(key);
    if (existing) {
      existing.panel.reveal();
      await load(existing);
      return;
    }
    const panel = vscode.window.createWebviewPanel("todoforge.issue", `#${number} · ${repoLabel(repo)}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [],
      enableFindWidget: true,
    });
    const view: OpenView = { panel, repo, number, loading: false };
    views.set(key, view);
    panel.onDidDispose(() => views.delete(key));
    panel.webview.onDidReceiveMessage((message: unknown) => {
      if (message && typeof message === "object") {
        onMessage(view, message as { type?: unknown; value?: unknown }).catch((reason: unknown) => logError("Issue view action failed", reason));
      }
    });
    paint(view, renderMessage(vscode.l10n.t("Loading #{0}…", number), undefined));
    await load(view);
  };

  return {
    show,
    dispose: () => {
      for (const view of views.values()) {
        view.panel.dispose();
      }
      views.clear();
    },
  };
};
