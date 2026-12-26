import { randomBytes } from "node:crypto";

import * as vscode from "vscode";

import { clientFor, describeError, repoAssignees, repoLabels, repoMilestones } from "./githubSession";

import { logError } from "../logger";
import type { TodoMatch } from "../types";
import { repoLabel, type GitHubRepo } from "../utils/github";
import type { GitHubClient, IssueDetail, IssuePatch } from "../utils/githubApi";
import { pageShell, renderIssueBody, renderMessage, type IssueViewData, type Strings } from "../utils/issueHtml";

/**
 * **View GitHub Issue**: the issue in an editor tab. Title, state,
 * description, timeline (comments, label and assignee changes, linked pull
 * requests) and a sidebar with assignees, labels, projects, milestone,
 * sub-issues and the TODOs that carry the number. Loaded only when opened,
 * after a change and on Refresh. The title, description, labels, assignees
 * and milestone can be changed, comments written, and the issue closed or
 * reopened; each change is one request and the page shows GitHub's answer.
 */

export interface IssueViewDeps {
  /** TODOs in the workspace that carry this issue number in this repository. */
  todosFor: (repo: GitHubRepo, number: number) => Promise<TodoMatch[]>;
  openTodo: (id: string) => Promise<void>;
  /** The issue was closed or reopened here, so its TODOs can follow. */
  onDidChangeState: (repo: GitHubRepo, number: number) => void;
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
  editTitle: vscode.l10n.t("Edit title"),
  edit: vscode.l10n.t("Edit"),
  description: vscode.l10n.t("Description"),
  save: vscode.l10n.t("Save"),
  cancel: vscode.l10n.t("Cancel"),
  comment: vscode.l10n.t("Comment"),
  commentPlaceholder: process.platform === "darwin" ? vscode.l10n.t("Leave a comment (Markdown). Cmd+Enter sends it.") : vscode.l10n.t("Leave a comment (Markdown). Ctrl+Enter sends it."),
  closeIssue: vscode.l10n.t("Close issue"),
  closeNotPlanned: vscode.l10n.t("Close as not planned"),
  reopenIssue: vscode.l10n.t("Reopen issue"),
  editLabels: vscode.l10n.t("Edit labels"),
  editAssignees: vscode.l10n.t("Edit assignees"),
  editMilestone: vscode.l10n.t("Edit milestone"),
});

interface OpenView {
  panel: vscode.WebviewPanel;
  repo: GitHubRepo;
  number: number;
  issue?: IssueDetail;
  client?: GitHubClient;
  loading: boolean;
}

const EDITS = new Set(["editTitle", "saveBody", "comment", "setState", "editLabels", "editAssignees", "editMilestone"]);

const nonce = (): string => randomBytes(16).toString("base64");

export const createIssueViews = (deps: IssueViewDeps): IssueViews => {
  const views = new Map<string, OpenView>();
  const keyOf = (repo: GitHubRepo, number: number): string => `${repoLabel(repo).toLowerCase()}#${number}`;

  const paint = (view: OpenView, body: string): void => {
    view.panel.webview.html = pageShell({ nonce: nonce(), cspSource: view.panel.webview.cspSource, title: `#${view.number}`, body });
  };

  const load = async (view: OpenView, error?: string): Promise<void> => {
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
        editable: !issue.isPullRequest,
        error,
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

  /** Sends one change and shows the issue again, with GitHub's error above it if the change was refused. */
  const change = async (view: OpenView, send: (client: GitHubClient) => Promise<unknown>): Promise<void> => {
    if (!view.client) {
      return;
    }
    void view.panel.webview.postMessage({ type: "busy", value: true });
    let error: string | undefined;
    try {
      await send(view.client);
    } catch (reason) {
      logError(`Changing issue #${view.number} failed`, reason);
      error = describeError(reason, view.repo);
    }
    await load(view, error);
  };

  const update = (view: OpenView, patch: IssuePatch): Promise<void> =>
    change(view, async (client) => {
      await client.updateIssue(view.number, patch);
      if (patch.state) {
        deps.onDidChangeState(view.repo, view.number);
      }
    });

  /** Lists from the repository; a failure is shown and nothing changes. */
  const pickFrom = async <T>(view: OpenView, read: (client: GitHubClient) => Promise<T>): Promise<T | undefined> => {
    if (!view.client) {
      return undefined;
    }
    try {
      return await read(view.client);
    } catch (reason) {
      void vscode.window.showErrorMessage(describeError(reason, view.repo));
      return undefined;
    }
  };

  const editTitle = async (view: OpenView): Promise<void> => {
    const current = view.issue?.title ?? "";
    const title = await vscode.window.showInputBox({
      title: vscode.l10n.t("Title of #{0}", view.number),
      value: current,
      validateInput: (value) => (value.trim() ? undefined : vscode.l10n.t("The title cannot be empty.")),
    });
    if (title !== undefined && title.trim() !== current) {
      await update(view, { title: title.trim() });
    }
  };

  const editLabels = async (view: OpenView): Promise<void> => {
    const all = await pickFrom(view, (client) => repoLabels(client, view.repo));
    if (!all || !view.issue) {
      return;
    }
    const current = new Set(view.issue.labels.map((label) => label.name.toLowerCase()));
    const picked = await vscode.window.showQuickPick(
      all.map((label) => ({ label: label.name, description: label.description, picked: current.has(label.name.toLowerCase()) })),
      { canPickMany: true, title: vscode.l10n.t("Labels for #{0}", view.number) },
    );
    if (picked) {
      await update(view, { labels: picked.map((item) => item.label) });
    }
  };

  const editAssignees = async (view: OpenView): Promise<void> => {
    const all = await pickFrom(view, (client) => repoAssignees(client, view.repo));
    if (!all || !view.issue) {
      return;
    }
    const current = new Set(view.issue.assignees.map((login) => login.toLowerCase()));
    // Someone already assigned stays in the list even when GitHub no longer offers them.
    const logins = [...new Set([...view.issue.assignees, ...all])];
    const picked = await vscode.window.showQuickPick(
      logins.map((login) => ({ label: login, picked: current.has(login.toLowerCase()) })),
      { canPickMany: true, title: vscode.l10n.t("Assignees for #{0}", view.number) },
    );
    if (picked) {
      await update(view, { assignees: picked.map((item) => item.label) });
    }
  };

  const editMilestone = async (view: OpenView): Promise<void> => {
    const all = await pickFrom(view, (client) => repoMilestones(client, view.repo));
    if (!all || !view.issue) {
      return;
    }
    const currentNumber = view.issue.milestoneNumber;
    const none = { label: vscode.l10n.t("No milestone"), number: null as number | null };
    const items = [none, ...all.filter((milestone) => milestone.open).map((milestone) => ({ label: milestone.title, number: milestone.number as number | null }))];
    const picked = await vscode.window.showQuickPick(
      items.map((item) => ({ ...item, description: item.number === (currentNumber ?? null) ? vscode.l10n.t("current") : undefined })),
      { title: vscode.l10n.t("Milestone for #{0}", view.number) },
    );
    if (picked && picked.number !== (currentNumber ?? null)) {
      await update(view, { milestone: picked.number });
    }
  };

  const onMessage = async (view: OpenView, message: { type?: unknown; value?: unknown; text?: unknown }): Promise<void> => {
    const text = typeof message.text === "string" ? message.text : undefined;
    // Changes only for an issue that loaded and is not a pull request, as the page shows.
    const type = EDITS.has(String(message.type)) && (!view.issue || view.issue.isPullRequest) ? undefined : message.type;
    switch (type) {
      case "refresh":
        await load(view);
        break;
      case "editTitle":
        await editTitle(view);
        break;
      case "saveBody":
        if (text !== undefined && text !== view.issue?.body) {
          await update(view, { body: text });
        } else {
          await load(view);
        }
        break;
      case "comment":
        if (text?.trim()) {
          await change(view, (client) => client.addComment(view.number, text));
        }
        break;
      case "setState":
        if (message.value === "open") {
          await update(view, { state: "open", stateReason: "reopened" });
        } else if (message.value === "closed" || message.value === "not_planned") {
          await update(view, { state: "closed", stateReason: message.value === "closed" ? "completed" : "not_planned" });
        }
        break;
      case "editLabels":
        await editLabels(view);
        break;
      case "editAssignees":
        await editAssignees(view);
        break;
      case "editMilestone":
        await editMilestone(view);
        break;
      case "copyLink":
        if (view.issue?.url) {
          await vscode.env.clipboard.writeText(view.issue.url);
          vscode.window.setStatusBarMessage(`$(check) ${vscode.l10n.t("Copied the link to #{0}.", view.number)}`, 3000);
        }
        break;
      case "openOnGitHub":
        if (view.issue?.url) {
          await vscode.env.openExternal(vscode.Uri.parse(view.issue.url));
        }
        break;
      case "openIssue": {
        const number = Number(message.value);
        if (Number.isInteger(number) && number > 0) {
          await show(view.repo, number);
        }
        break;
      }
      case "openTodo":
        if (typeof message.value === "string") {
          await deps.openTodo(message.value);
        }
        break;
      default:
        // The page sends nothing else; anything more is ignored.
        break;
    }
    // A picker that was closed leaves the page as it was, with its buttons back on.
    void view.panel.webview.postMessage({ type: "busy", value: false });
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
        onMessage(view, message as { type?: unknown; value?: unknown; text?: unknown }).catch((reason: unknown) => logError("Issue view action failed", reason));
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
