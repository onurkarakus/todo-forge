import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

import { repoAssignees, repoLabels } from "./githubCreate";
import { clientFor, describeError, repositoryText } from "./githubSession";

import { logError } from "../logger";
import type { TodoMatch } from "../types";
import { repoLabel, type GitHubRepo } from "../utils/github";
import type { GitHubClient, IssueDetail, IssuePatch } from "../utils/githubApi";
import { pageShell, renderIssueBody, type IssueViewData, type Strings } from "../utils/githubHtml";

/**
 * The in-editor issue view: title, state, body, timeline (comments, label and
 * assignee changes, linked pull requests) and a sidebar. The user can edit the
 * title and body, change labels, assignees and milestone, comment, and close
 * or reopen the issue. Loaded only when opened.
 */

export interface IssueViewDeps {
  /** TODOs in the workspace that carry this issue number in this repository. */
  todosFor: (repo: GitHubRepo, number: number) => Promise<TodoMatch[]>;
  openTodo: (id: string) => Promise<void>;
  /** Called after the issue's state changed here, so TODOs can follow. */
  onDidChangeState: (repo: GitHubRepo, number: number) => void;
}

export const issueViewStrings = (): Strings => ({
  open: vscode.l10n.t("Open"),
  closed: vscode.l10n.t("Closed"),
  openedBy: vscode.l10n.t("opened by"),
  comments: vscode.l10n.t("comments"),
  editTitle: vscode.l10n.t("Edit title"),
  edit: vscode.l10n.t("Edit"),
  copyLink: vscode.l10n.t("Copy link"),
  openOnGitHub: vscode.l10n.t("Open on GitHub"),
  refresh: vscode.l10n.t("Refresh"),
  noDescription: vscode.l10n.t("No description."),
  save: vscode.l10n.t("Save"),
  cancel: vscode.l10n.t("Cancel"),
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
  closeIssue: vscode.l10n.t("Close issue"),
  closeNotPlanned: vscode.l10n.t("Close as not planned"),
  reopenIssue: vscode.l10n.t("Reopen issue"),
  comment: vscode.l10n.t("Comment"),
  commentPlaceholder: vscode.l10n.t("Leave a comment (Markdown). Ctrl+Enter to send."),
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
}

export const createIssueViews = (deps: IssueViewDeps): { show: (repo: GitHubRepo, number: number) => Promise<void> } & vscode.Disposable => {
  const views = new Map<string, OpenView>();

  const keyOf = (repo: GitHubRepo, number: number): string => `${repositoryText(repo).toLowerCase()}#${number}`;

  const render = async (view: OpenView, error?: string): Promise<void> => {
    const client = view.client ?? (await clientFor(view.repo));
    if (!client) {
      view.panel.webview.html = pageShell({
        nonce: randomBytes(16).toString("base64"),
        cspSource: view.panel.webview.cspSource,
        title: `#${view.number}`,
        body: `<p class="error">${vscode.l10n.t("Sign in to GitHub to see this issue.")}</p><button data-action="refresh">${vscode.l10n.t("Sign In")}</button>`,
      });
      return;
    }
    view.client = client;
    let data: IssueViewData;
    try {
      const issue = await client.getIssue(view.number);
      const [timeline, projects, todos] = await Promise.all([
        client.timeline(view.number).catch((reason: unknown) => {
          logError("Reading the issue timeline failed", reason);
          return [];
        }),
        issue.nodeId ? client.issueProjects(issue.nodeId).catch(() => undefined) : Promise.resolve(undefined),
        deps.todosFor(view.repo, view.number),
      ]);
      view.issue = issue;
      data = {
        repository: repositoryText(view.repo),
        issue,
        timeline,
        projects,
        todos: todos.map((match) => ({ id: match.id, label: `${match.tag}: ${match.text}`, where: `${match.relativePath}:${match.line + 1}` })),
        error,
      };
      view.panel.title = `#${issue.number} ${issue.title}`;
    } catch (reason) {
      logError(`Loading issue #${view.number} failed`, reason);
      view.panel.webview.html = pageShell({
        nonce: randomBytes(16).toString("base64"),
        cspSource: view.panel.webview.cspSource,
        title: `#${view.number}`,
        body: `<p class="error">${escape(describeError(reason, view.repo))}</p><button data-action="refresh">${vscode.l10n.t("Refresh")}</button>`,
      });
      return;
    }
    view.panel.webview.html = pageShell({
      nonce: randomBytes(16).toString("base64"),
      cspSource: view.panel.webview.cspSource,
      title: `#${view.number}`,
      body: renderIssueBody(data, issueViewStrings()),
    });
  };

  const update = async (view: OpenView, patch: IssuePatch): Promise<void> => {
    if (!view.client) {
      return;
    }
    void view.panel.webview.postMessage({ type: "busy", value: true });
    try {
      await view.client.updateIssue(view.number, patch);
      if (patch.state) {
        deps.onDidChangeState(view.repo, view.number);
      }
      await render(view);
    } catch (reason) {
      await render(view, describeError(reason, view.repo));
    }
  };

  const pickLabels = async (view: OpenView): Promise<void> => {
    if (!view.client || !view.issue) {
      return;
    }
    const current = new Set(view.issue.labels.map((label) => label.name.toLowerCase()));
    const all = await repoLabels(view.client, view.repo);
    const picked = await vscode.window.showQuickPick(
      all.map((label) => ({ label: label.name, description: label.description, picked: current.has(label.name.toLowerCase()) })),
      { canPickMany: true, title: vscode.l10n.t("Labels for #{0}", view.number) },
    );
    if (picked) {
      await update(view, { labels: picked.map((item) => item.label) });
    }
  };

  const pickAssignees = async (view: OpenView): Promise<void> => {
    if (!view.client || !view.issue) {
      return;
    }
    const current = new Set(view.issue.assignees.map((login) => login.toLowerCase()));
    const all = await repoAssignees(view.client, view.repo);
    const picked = await vscode.window.showQuickPick(
      all.map((login) => ({ label: login, picked: current.has(login.toLowerCase()) })),
      { canPickMany: true, title: vscode.l10n.t("Assignees for #{0}", view.number) },
    );
    if (picked) {
      await update(view, { assignees: picked.map((item) => item.label) });
    }
  };

  const pickMilestone = async (view: OpenView): Promise<void> => {
    if (!view.client || !view.issue) {
      return;
    }
    const milestones = await view.client.listMilestones();
    const none = { label: vscode.l10n.t("No milestone"), number: null as number | null };
    const picked = await vscode.window.showQuickPick(
      [none, ...milestones.map((milestone) => ({ label: milestone.title, number: milestone.number as number | null, picked: milestone.number === view.issue?.milestone?.number }))],
      { title: vscode.l10n.t("Milestone for #{0}", view.number) },
    );
    if (picked) {
      await update(view, { milestone: picked.number });
    }
  };

  const onMessage = async (view: OpenView, message: { type?: string; value?: string; text?: string }): Promise<void> => {
    switch (message.type) {
      case "refresh":
        await render(view);
        return;
      case "editTitle": {
        const title = await vscode.window.showInputBox({ title: vscode.l10n.t("Title of #{0}", view.number), value: view.issue?.title ?? "", validateInput: (value) => (value.trim() ? undefined : vscode.l10n.t("The title cannot be empty.")) });
        if (title !== undefined && title.trim() !== view.issue?.title) {
          await update(view, { title: title.trim() });
        }
        return;
      }
      case "saveBody":
        if (typeof message.text === "string") {
          await update(view, { body: message.text });
        }
        return;
      case "comment":
        if (typeof message.text === "string" && message.text.trim() && view.client) {
          void view.panel.webview.postMessage({ type: "busy", value: true });
          try {
            await view.client.addComment(view.number, message.text);
            await render(view);
          } catch (reason) {
            await render(view, describeError(reason, view.repo));
          }
        }
        return;
      case "setState":
        if (message.value === "open") {
          await update(view, { state: "open", stateReason: "reopened" });
        } else if (message.value === "closed" || message.value === "not_planned") {
          await update(view, { state: "closed", stateReason: message.value === "closed" ? "completed" : "not_planned" });
        }
        return;
      case "editLabels":
        await pickLabels(view);
        return;
      case "editAssignees":
        await pickAssignees(view);
        return;
      case "editMilestone":
        await pickMilestone(view);
        return;
      case "copyLink":
        if (view.issue?.url) {
          await vscode.env.clipboard.writeText(view.issue.url);
          vscode.window.setStatusBarMessage(vscode.l10n.t("Copied the link to #{0}.", view.number), 3000);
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
        return;
    }
  };

  const show = async (repo: GitHubRepo, number: number): Promise<void> => {
    const key = keyOf(repo, number);
    const existing = views.get(key);
    if (existing) {
      existing.panel.reveal();
      await render(existing);
      return;
    }
    const panel = vscode.window.createWebviewPanel("todoforge.issue", `#${number} · ${repoLabel(repo)}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [],
      enableFindWidget: true,
    });
    const view: OpenView = { panel, repo, number };
    views.set(key, view);
    panel.onDidDispose(() => views.delete(key));
    panel.webview.onDidReceiveMessage((message: unknown) => {
      if (message && typeof message === "object") {
        onMessage(view, message as { type?: string; value?: string; text?: string }).catch((reason: unknown) => logError("Issue view action failed", reason));
      }
    });
    panel.webview.html = pageShell({
      nonce: randomBytes(16).toString("base64"),
      cspSource: panel.webview.cspSource,
      title: `#${number}`,
      body: `<p class="muted">${vscode.l10n.t("Loading #{0}…", number)}</p>`,
    });
    await render(view);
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

const escape = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
