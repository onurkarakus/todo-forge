import * as vscode from "vscode";

import type { IssueDrafts } from "./githubDraft";
import { linkIssues, offerTicketUrl, type IssueLink } from "./githubLink";
import { cached, clientFor, describeError, isAuthError, issuesCreated, repositoryText } from "./githubSession";

import type { IssueFacts } from "../git/gitContext";
import { logError, logInfo } from "../logger";
import type { TodoMatch } from "../types";
import { issueTitle, repoLabel, singleIssueBody, type GitHubRepo, type IssueItem } from "../utils/github";
import {
  findByName,
  GitHubApiError,
  parseProject,
  priorityOption,
  quickLabels,
  statusOption,
  type CreatedIssue,
  type GitHubClient,
  type Label,
  type ProjectInfo,
} from "../utils/githubApi";

/**
 * Creates GitHub issues through the API (`todoforge.github.mode: api`): the
 * quick path (Enter in the title box) and the engine the `newissue.md` draft
 * uses. Requests start only from the user's action.
 */

export interface ApiIssueRequest {
  matches: readonly TodoMatch[];
  items: readonly IssueItem[];
  facts: Map<string, IssueFacts>;
  target: { repo: GitHubRepo; fromRemote: boolean };
  ticketUrl: () => string;
  /** The 1.6 browser form, offered when the API path fails. */
  openBrowser: () => Promise<void>;
}

/** GitHub logins: letters, digits and single hyphens, up to 39 characters. */
export const looksLikeLogin = (value: string | undefined): value is string =>
  value !== undefined && /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(value);

export const MAX_SUB_ISSUES = 50;

export const configuredLabels = (folder: vscode.Uri | undefined): string[] => {
  const labels = vscode.workspace.getConfiguration("todoforge", folder).get<unknown>("github.labels");
  return Array.isArray(labels) ? labels.filter((label): label is string => typeof label === "string" && label.trim() !== "") : [];
};

export const configuredProject = (folder: vscode.Uri | undefined): string =>
  (vscode.workspace.getConfiguration("todoforge", folder).get<string>("github.project") ?? "").trim();

const folderOf = (match: TodoMatch | undefined): vscode.Uri | undefined =>
  match?.workspaceFolder ? vscode.Uri.file(match.workspaceFolder) : undefined;

/** One issue to create. */
export interface IssueSpec {
  title: string;
  body: string;
  labels: readonly string[];
  /** Added only when the repository already has a label with this name. */
  tagLabel?: string;
  assignees: readonly string[];
  /** `filter`: drop names GitHub cannot assign. `strict`: stop with an error. */
  assigneeMode: "filter" | "strict";
  milestone?: string;
  /** Projects Status option name; empty uses the parent's, then Backlog. */
  status?: string;
  priority?: string;
  due?: string;
  match?: TodoMatch;
}

export interface CreatePlan {
  repo: GitHubRepo;
  parent: IssueSpec;
  /** Sub-issues, each with its TODO. */
  children: readonly (IssueSpec & { key: string; match: TodoMatch })[];
  project?: string;
}

export interface CreateResult {
  parent?: CreatedIssue;
  children: Map<string, CreatedIssue>;
  linked: number;
  /** Things that did not work but did not stop the issues from being made. */
  warnings: string[];
  error?: unknown;
}

const labelKey = (repo: GitHubRepo): string => `labels:${repositoryText(repo).toLowerCase()}`;
const assigneeKey = (repo: GitHubRepo): string => `assignees:${repositoryText(repo).toLowerCase()}`;

export const repoLabels = (client: GitHubClient, repo: GitHubRepo): Promise<Label[]> => cached(labelKey(repo), () => client.listLabels());
export const repoAssignees = (client: GitHubClient, repo: GitHubRepo): Promise<string[]> =>
  cached(assigneeKey(repo), () => client.listAssignees());

/** Projects can be slow to look up; one per window and project is enough. */
const projectCache = new Map<string, ProjectInfo>();

export const projectInfo = async (client: GitHubClient, value: string): Promise<ProjectInfo | undefined> => {
  const parsed = parseProject(value);
  if (!parsed) {
    return undefined;
  }
  const key = `${parsed.owner.toLowerCase()}/${parsed.number}`;
  const hit = projectCache.get(key);
  if (hit) {
    return hit;
  }
  const info = await client.findProject(parsed.owner, parsed.number);
  projectCache.set(key, info);
  return info;
};

export const clearProjectCache = (): void => {
  projectCache.clear();
};

const dueLine = (body: string, due: string | undefined): string => {
  if (!due || body.includes(due)) {
    return body;
  }
  return `${body.trim()}\n\nDue: ${due}`;
};

/** Checks names, milestone and project before anything is created, so a typo creates nothing. */
const prepare = async (
  client: GitHubClient,
  plan: CreatePlan,
): Promise<{ milestone?: number; project?: ProjectInfo; assignable?: string[]; labels: Label[] }> => {
  const specs = [plan.parent, ...plan.children];
  let milestone: number | undefined;
  const wantedMilestone = plan.parent.milestone?.trim();
  if (wantedMilestone) {
    const milestones = await client.listMilestones();
    const byNumber = /^#?(\d+)$/.exec(wantedMilestone);
    const found = byNumber
      ? milestones.find((item) => item.number === Number(byNumber[1]))
      : milestones.find((item) => item.title.toLowerCase() === wantedMilestone.toLowerCase());
    if (!found) {
      const open = milestones.slice(0, 8).map((item) => item.title).join(", ");
      throw new GitHubApiError(
        "validation",
        open
          ? vscode.l10n.t("Milestone \"{0}\" is not an open milestone in {1}. Open milestones: {2}.", wantedMilestone, repoLabel(plan.repo), open)
          : vscode.l10n.t("Milestone \"{0}\" is not an open milestone in {1}, which has none.", wantedMilestone, repoLabel(plan.repo)),
      );
    }
    milestone = found.number;
  }

  let assignable: string[] | undefined;
  if (specs.some((spec) => spec.assignees.length > 0)) {
    try {
      assignable = await repoAssignees(client, plan.repo);
    } catch (error) {
      if (specs.some((spec) => spec.assigneeMode === "strict" && spec.assignees.length > 0)) {
        throw error;
      }
      assignable = [];
    }
    for (const spec of specs) {
      if (spec.assigneeMode !== "strict") {
        continue;
      }
      const unknown = spec.assignees.filter((name) => !findByName(assignable ?? [], name));
      if (unknown.length > 0) {
        throw new GitHubApiError(
          "validation",
          vscode.l10n.t("These people cannot be assigned in {0}: {1}. Remove them from Assignees, or press Ctrl+Space there to pick.", repoLabel(plan.repo), unknown.join(", ")),
        );
      }
    }
  }

  let labels: Label[] = [];
  if (specs.some((spec) => spec.tagLabel)) {
    try {
      labels = await repoLabels(client, plan.repo);
    } catch (error) {
      if (isAuthError(error)) {
        throw error;
      }
      logError("Reading labels failed; the tag is not added as a label", error);
    }
  }

  let project: ProjectInfo | undefined;
  if (plan.project) {
    project = await projectInfo(client, plan.project);
    const wanted = plan.parent.status?.trim();
    if (wanted && project?.status && !statusOption(project.status.options, wanted)) {
      throw new GitHubApiError(
        "validation",
        vscode.l10n.t(
          "Status \"{0}\" is not in project {1}. Options: {2}.",
          wanted,
          project.title || plan.project,
          project.status.options.map((option) => option.name).join(", "),
        ),
      );
    }
    if (wanted && project && !project.status) {
      throw new GitHubApiError("validation", vscode.l10n.t("Project {0} has no Status field. Clear Status.", project.title || plan.project));
    }
  }
  return { milestone, project, assignable, labels };
};

/**
 * The labels sent with the issue. The tag is added when the repository has
 * that label; the priority becomes a `priority: high` label when the project
 * has no Priority field to hold it.
 */
const finalLabels = (spec: IssueSpec, labels: readonly Label[], project: ProjectInfo | undefined): string[] => {
  const priority = spec.priority && !project?.priority ? [`priority: ${spec.priority}`] : [];
  return quickLabels([...spec.labels, ...priority], [], spec.tagLabel ?? "", spec.tagLabel ? labels.map((label) => label.name) : []);
};

const finalAssignees = (spec: IssueSpec, assignable: readonly string[] | undefined): string[] => {
  if (spec.assignees.length === 0) {
    return [];
  }
  return spec.assignees
    .map((name) => findByName(assignable ?? [], name))
    .filter((name): name is string => name !== undefined);
};

/** Adds the issue to the project and sets Status, Priority and the due date there. Failures become warnings. */
const placeInProject = async (
  client: GitHubClient,
  project: ProjectInfo,
  issue: CreatedIssue,
  spec: IssueSpec,
  status: string | undefined,
  warnings: string[],
): Promise<void> => {
  let item: string;
  try {
    item = await client.addToProject(project.id, issue.nodeId);
  } catch (error) {
    warnings.push(vscode.l10n.t("#{0} was not added to project {1}: {2}", issue.number, project.title, error instanceof Error ? error.message : String(error)));
    return;
  }
  const sets: Promise<void>[] = [];
  const option = status && project.status ? statusOption(project.status.options, status) : undefined;
  if (option && project.status) {
    sets.push(client.setStatus(project.id, item, project.status.id, option.id));
  }
  const priority = spec.priority && project.priority ? priorityOption(project.priority.options, spec.priority) : undefined;
  if (priority && project.priority) {
    sets.push(client.setStatus(project.id, item, project.priority.id, priority.id));
  }
  if (spec.due && project.due) {
    sets.push(client.setDate(project.id, item, project.due.id, spec.due));
  }
  const results = await Promise.allSettled(sets);
  for (const result of results) {
    if (result.status === "rejected") {
      warnings.push(vscode.l10n.t("A project field of #{0} was not set: {1}", issue.number, String(result.reason instanceof Error ? result.reason.message : result.reason)));
    }
  }
};

/** Status for a new issue in a project: written, else the TODO's `~status`, else Backlog when the project has it. */
const statusFor = (spec: IssueSpec, inherited: string | undefined, project: ProjectInfo | undefined): string | undefined => {
  const own = spec.status?.trim() || spec.match?.meta?.status;
  if (own) {
    return own;
  }
  if (inherited) {
    return inherited;
  }
  return project?.status && statusOption(project.status.options, "backlog") ? "backlog" : undefined;
};

/**
 * Creates the parent (or only) issue, then each sub-issue in order, and writes
 * each issue number into its TODO. `done` holds issues made by an earlier try
 * of the same draft, so a retry does not make them twice.
 */
export const runPlan = async (
  client: GitHubClient,
  plan: CreatePlan,
  progress: vscode.Progress<{ message?: string; increment?: number }>,
  done: { parent?: CreatedIssue; children: Map<string, CreatedIssue> } = { children: new Map() },
): Promise<CreateResult> => {
  const result: CreateResult = { parent: done.parent, children: done.children, linked: 0, warnings: [] };
  const links: IssueLink[] = [];
  try {
    const ready = await prepare(client, plan);
    const parentStatus = statusFor(plan.parent, undefined, ready.project);
    if (!result.parent) {
      progress.report({ message: vscode.l10n.t("Creating the issue…") });
      result.parent = await client.createIssue({
        title: plan.parent.title,
        body: ready.project?.due ? plan.parent.body : dueLine(plan.parent.body, plan.parent.due),
        labels: finalLabels(plan.parent, ready.labels, ready.project),
        assignees: finalAssignees(plan.parent, ready.assignable),
        milestone: ready.milestone,
      });
      logInfo(`Created issue #${result.parent.number} in ${repoLabel(plan.repo)}`);
      if (ready.project) {
        await placeInProject(client, ready.project, result.parent, plan.parent, parentStatus, result.warnings);
      }
    }
    const parent = result.parent;
    if (plan.parent.match) {
      links.push({ match: plan.parent.match, number: parent.number });
    }
    let subIssuesWork = true;
    const total = plan.children.length;
    for (const [index, child] of plan.children.entries()) {
      const existing = result.children.get(child.key);
      if (existing) {
        links.push({ match: child.match, number: existing.number });
        continue;
      }
      progress.report({ message: vscode.l10n.t("Creating sub-issue {0} of {1}…", index + 1, total), increment: 100 / Math.max(1, total) });
      const body = `${ready.project?.due ? child.body : dueLine(child.body, child.due)}\n\nPart of #${parent.number}`;
      const created = await client.createIssue({
        title: child.title,
        body,
        labels: finalLabels(child, ready.labels, ready.project),
        assignees: finalAssignees(child, ready.assignable),
        milestone: ready.milestone,
      });
      result.children.set(child.key, created);
      links.push({ match: child.match, number: created.number });
      if (subIssuesWork) {
        try {
          await client.addSubIssue(parent.number, created.id);
        } catch (error) {
          if (isAuthError(error)) {
            throw error;
          }
          subIssuesWork = false;
          logError("Linking a sub-issue failed", error);
          result.warnings.push(
            vscode.l10n.t("GitHub did not accept sub-issues here ({0}). Each issue says \"Part of #{1}\" instead.", error instanceof Error ? error.message : String(error), parent.number),
          );
        }
      }
      if (ready.project) {
        await placeInProject(client, ready.project, created, child, statusFor(child, parentStatus, ready.project), result.warnings);
      }
    }
  } catch (error) {
    result.error = error;
  }
  result.linked = links.length > 0 ? await linkIssues(links) : 0;
  return result;
};

const plural = (count: number): string => (count === 1 ? vscode.l10n.t("1 TODO") : vscode.l10n.t("{0} TODOs", count));

/** Runs a plan with a progress notification, a sign-in retry and a clear report. Returns true when everything was created. */
export const executePlan = async (
  plan: CreatePlan,
  options: {
    ticketUrl: () => string;
    openBrowser?: () => Promise<void>;
    done?: { parent?: CreatedIssue; children: Map<string, CreatedIssue> };
  },
): Promise<{ ok: boolean; result?: CreateResult }> => {
  const project = !!plan.project;
  let client = await clientFor(plan.repo, { project });
  if (!client) {
    void vscode.window.showInformationMessage(vscode.l10n.t("GitHub sign-in was cancelled. No issue was created."));
    return { ok: false };
  }
  const done = options.done ?? { children: new Map<string, CreatedIssue>() };
  const run = (signedIn: GitHubClient): Thenable<CreateResult> =>
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("GitHub: {0}", repoLabel(plan.repo)) },
      (progress) => runPlan(signedIn, plan, progress, done),
    );
  let result = await run(client);
  if (result.error && isAuthError(result.error) && !result.parent) {
    const again = vscode.l10n.t("Sign In Again");
    const choice = await vscode.window.showWarningMessage(describeError(result.error, plan.repo), again);
    if (choice !== again) {
      return { ok: false, result };
    }
    client = await clientFor(plan.repo, { project, fresh: true });
    if (!client) {
      return { ok: false, result };
    }
    result = await run(client);
  }
  const wanted = plan.children.length;
  const made = result.children.size;
  for (const warning of result.warnings) {
    void vscode.window.showWarningMessage(warning);
  }
  const openIssue = vscode.l10n.t("Open Issue");
  const parent = result.parent;
  if (result.error) {
    logError("Creating the GitHub issue failed", result.error);
    const message = describeError(result.error, plan.repo);
    const browser = vscode.l10n.t("Use Browser Form");
    const actions = parent ? [openIssue] : options.openBrowser ? [browser] : [];
    const text = parent
      ? wanted > 0
        ? vscode.l10n.t("Created #{0} and {1} of {2} sub-issues, then stopped: {3} Run it again for the rest.", parent.number, made, wanted, message)
        : vscode.l10n.t("Created #{0}, then stopped: {1}", parent.number, message)
      : message;
    const choice = await vscode.window.showErrorMessage(text, ...actions);
    if (choice === openIssue && parent?.url) {
      await vscode.env.openExternal(vscode.Uri.parse(parent.url));
    } else if (choice === browser && options.openBrowser) {
      await options.openBrowser();
    }
    return { ok: false, result };
  }
  if (!parent) {
    return { ok: false, result };
  }
  if (result.linked > 0) {
    issuesCreated.fire(plan.repo);
  }
  const summary =
    wanted > 0
      ? vscode.l10n.t("Created #{0} with {1} sub-issues in {2}. {3} now carry their issue number.", parent.number, made, repoLabel(plan.repo), plural(result.linked))
      : result.linked > 0
        ? vscode.l10n.t("Created #{0} in {1} and added it to the TODO.", parent.number, repoLabel(plan.repo))
        : vscode.l10n.t("Created #{0} in {1}.", parent.number, repoLabel(plan.repo));
  void vscode.window.showInformationMessage(summary, openIssue).then(async (choice) => {
    if (choice === openIssue && parent.url) {
      await vscode.env.openExternal(vscode.Uri.parse(parent.url));
    }
  });
  const firstNumber = plan.children.length > 0 ? [...result.children.values()][0]?.number : parent.number;
  if (firstNumber !== undefined && result.linked > 0) {
    await offerTicketUrl(plan.repo, firstNumber, options.ticketUrl());
  }
  return { ok: true, result };
};

type TitleAnswer = { action: "create" | "edit" | "browser"; title: string } | undefined;

/** The "Create Issue" box: Enter creates, the pencil opens `newissue.md`, the globe opens the browser form. */
export const askTitle = (repo: GitHubRepo, initial: string, count: number): Promise<TitleAnswer> =>
  new Promise<TitleAnswer>((resolve) => {
    const box = vscode.window.createInputBox();
    const edit: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("edit"), tooltip: vscode.l10n.t("Edit Description") };
    const browser: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("globe"), tooltip: vscode.l10n.t("Open in Browser Instead") };
    box.title = count > 1 ? vscode.l10n.t("Create Issue in {0} ({1} sub-issues)", repoLabel(repo), count) : vscode.l10n.t("Create Issue in {0}", repoLabel(repo));
    box.value = initial;
    box.placeholder = count > 1 ? vscode.l10n.t("Title of the parent issue") : vscode.l10n.t("Issue title");
    box.prompt = vscode.l10n.t(
      "Set the issue title. Confirm to create the issue now or use the edit button to edit the issue title and description. (Press 'Enter' to confirm or 'Escape' to cancel)",
    );
    box.buttons = [edit, browser];
    box.ignoreFocusOut = true;
    let answer: TitleAnswer;
    box.onDidChangeValue(() => {
      box.validationMessage = undefined;
    });
    box.onDidAccept(() => {
      const title = box.value.trim();
      if (!title) {
        box.validationMessage = vscode.l10n.t("Type a title first, or use the edit button.");
        return;
      }
      answer = { action: "create", title };
      box.hide();
    });
    box.onDidTriggerButton((button) => {
      answer = { action: button === edit ? "edit" : "browser", title: box.value.trim() };
      box.hide();
    });
    box.onDidHide(() => {
      box.dispose();
      resolve(answer);
    });
    box.show();
  });

/** Issue settings for a sub-issue or a single TODO, from the TODO itself. */
export const specForTodo = (
  match: TodoMatch,
  item: IssueItem,
  repo: GitHubRepo,
  labels: readonly string[],
  assigneeMode: "filter" | "strict",
): IssueSpec => ({
  title: issueTitle(item),
  body: singleIssueBody(repo, item),
  labels: [...labels, ...(match.meta?.labels ?? [])],
  tagLabel: match.kind === "tag" ? match.tag : undefined,
  assignees: looksLikeLogin(match.meta?.owner) ? [match.meta.owner] : [],
  assigneeMode,
  priority: match.meta?.priority,
  due: match.meta?.due,
  match,
});

/**
 * The parent issue for several TODOs: the labels all of them share, a short
 * summary with the files (GitHub lists the sub-issues itself), the latest due
 * date and no assignee.
 */
export const parentDefaults = (
  matches: readonly TodoMatch[],
  items: readonly IssueItem[],
  configured: readonly string[],
): { labels: string[]; body: string; due?: string } => {
  const lists = matches.map((match) => (match.meta?.labels ?? []).map((label) => label.toLowerCase()));
  const shared = (matches[0]?.meta?.labels ?? []).filter((label) => lists.every((list) => list.includes(label.toLowerCase())));
  const labels = quickLabels(configured, shared, "", []);
  const files = new Map<string, number>();
  for (const item of items) {
    files.set(item.path, (files.get(item.path) ?? 0) + 1);
  }
  const folder = commonFolderOf([...files.keys()]);
  const lines = [
    folder
      ? vscode.l10n.t("{0} TODOs in `{1}`, one sub-issue each.", items.length, folder)
      : vscode.l10n.t("{0} TODOs, one sub-issue each.", items.length),
    "",
    ...[...files.entries()].map(([file, count]) => `- \`${file}\`${count > 1 ? ` (${count})` : ""}`),
  ];
  const dues = matches.map((match) => match.meta?.due).filter((due): due is string => !!due).sort();
  return { labels, body: lines.join("\n"), due: dues[dues.length - 1] };
};

const commonFolderOf = (paths: readonly string[]): string => {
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

/** Entry point for `api` mode. */
export const createWithApi = async (request: ApiIssueRequest, drafts: IssueDrafts): Promise<void> => {
  const { matches, items, target } = request;
  const first = matches[0];
  const firstItem = items[0];
  if (!first || !firstItem) {
    return;
  }
  if (matches.length > MAX_SUB_ISSUES) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t("Pick at most {0} TODOs for one issue; {1} are selected.", MAX_SUB_ISSUES, matches.length),
    );
    return;
  }
  const multi = matches.length > 1;
  const answer = await askTitle(target.repo, multi ? "" : issueTitle(firstItem), matches.length);
  if (!answer) {
    return;
  }
  if (answer.action === "browser") {
    await request.openBrowser();
    return;
  }
  if (answer.action === "edit") {
    await drafts.open(request, answer.title);
    return;
  }
  const folder = folderOf(first);
  const labels = configuredLabels(folder);
  const project = configuredProject(folder);
  const parent = parentDefaults(matches, items, labels);
  const plan: CreatePlan = multi
    ? {
        repo: target.repo,
        parent: {
          title: answer.title,
          body: parent.body,
          labels: parent.labels,
          assignees: [],
          assigneeMode: "filter",
          due: parent.due,
        },
        children: matches.map((match, index) => ({
          ...specForTodo(match, items[index] ?? firstItem, target.repo, labels, "filter"),
          key: String(index + 1),
          match,
        })),
        project: project || undefined,
      }
    : {
        repo: target.repo,
        parent: { ...specForTodo(first, firstItem, target.repo, labels, "filter"), title: answer.title },
        children: [],
        project: project || undefined,
      };
  await executePlan(plan, { ticketUrl: request.ticketUrl, openBrowser: request.openBrowser });
};
