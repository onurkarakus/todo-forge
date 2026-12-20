import * as vscode from "vscode";

import type { IssueDrafts } from "./githubDraft";
import { linkIssue, offerTicketUrl } from "./githubLink";
import { clientFor, describeError, isAuthError, repoLabelNames, type SignInOptions } from "./githubSession";
import { configuredProject, createOne, resolveProject } from "./githubProject";
import { createWithSubIssues } from "./githubSubIssues";

import { logError, logInfo } from "../logger";
import type { TodoMatch } from "../types";
import { issueBody, issueTitle, repoLabel, sameRepo, type GitHubRepo, type IssueItem } from "../utils/github";
import { quickLabels, type CreatedIssue, type GitHubClient } from "../utils/githubApi";
import { latestDue, MAX_SUB_ISSUES, parentBody } from "../utils/issuePlan";

/**
 * **Create GitHub Issue…** in `api` mode: one title box, Enter creates the
 * issue with VS Code's GitHub sign-in and writes `#number` into the TODO.
 * Several TODOs become a parent issue with one sub-issue each.
 * The pencil button opens the `NewIssue.md` draft for more fields, the globe
 * button the browser form. Requests start only from the user's action.
 */

export interface ApiIssueRequest {
  matches: readonly TodoMatch[];
  items: readonly IssueItem[];
  repo: GitHubRepo;
  /** Title to start from: the TODO text, or a name for several TODOs. */
  title: string;
  ticketUrl: () => string;
  /** The 1.6 browser form, for the globe button and when the API path fails. */
  openBrowser: () => Promise<void>;
}

type TitleAnswer = { action: "create" | "draft" | "browser"; title: string } | undefined;

/** The title box: Enter creates the issue, the pencil opens the draft, the globe the browser form. */
const askTitle = (repo: GitHubRepo, initial: string, count: number): Promise<TitleAnswer> =>
  new Promise<TitleAnswer>((resolve) => {
    const box = vscode.window.createInputBox();
    const draft: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("edit"), tooltip: vscode.l10n.t("Edit Details in a Draft…") };
    const browser: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("globe"), tooltip: vscode.l10n.t("Open in Browser Instead") };
    box.title =
      count > 1
        ? vscode.l10n.t("Create Issue in {0} for {1} TODOs", repoLabel(repo), count)
        : vscode.l10n.t("Create Issue in {0}", repoLabel(repo));
    box.value = initial;
    box.placeholder = vscode.l10n.t("Issue title");
    box.prompt = vscode.l10n.t("Press Enter to create the issue, or Escape to cancel.");
    box.buttons = [draft, browser];
    box.ignoreFocusOut = true;
    let answer: TitleAnswer;
    box.onDidChangeValue(() => {
      box.validationMessage = undefined;
    });
    box.onDidAccept(() => {
      const title = box.value.trim();
      if (!title) {
        box.validationMessage = vscode.l10n.t("Type a title first.");
        return;
      }
      answer = { action: "create", title };
      box.hide();
    });
    box.onDidTriggerButton((button) => {
      answer = { action: button === draft ? "draft" : "browser", title: box.value.trim() };
      box.hide();
    });
    box.onDidHide(() => {
      box.dispose();
      resolve(answer);
    });
    box.show();
  });

export const configuredLabels = (match: TodoMatch): string[] => {
  const folder = match.workspaceFolder ? vscode.Uri.file(match.workspaceFolder) : undefined;
  const labels = vscode.workspace.getConfiguration("todoforge", folder).get<unknown>("github.labels");
  return Array.isArray(labels) ? labels.filter((label): label is string => typeof label === "string" && label.trim() !== "") : [];
};

/** Labels every selected TODO shares, so one issue for several TODOs does not take one TODO's labels. */
export const sharedLabels = (matches: readonly TodoMatch[]): string[] => {
  const lists = matches.map((match) => (match.meta?.labels ?? []).map((label) => label.toLowerCase()));
  return (matches[0]?.meta?.labels ?? []).filter((label) => lists.every((list) => list.includes(label.toLowerCase())));
};

/** The tag becomes a label only when the repository already has it; that needs the label list. */
const labelsFor = async (client: GitHubClient, request: ApiIssueRequest): Promise<string[]> => {
  const first = request.matches[0];
  if (!first) {
    return [];
  }
  const tags = new Set(request.matches.map((match) => (match.kind === "tag" ? match.tag.toLowerCase() : "")));
  const tag = tags.size === 1 && first.kind === "tag" ? first.tag : "";
  let existing: string[] = [];
  if (tag) {
    try {
      existing = await repoLabelNames(client, request.repo);
    } catch (error) {
      if (isAuthError(error)) {
        throw error;
      }
      logError("Reading labels failed; the tag is not added as a label", error);
    }
  }
  return quickLabels(configuredLabels(first), sharedLabels(request.matches), tag, existing);
};

const create = (client: GitHubClient, request: ApiIssueRequest, title: string, projectValue: string): Thenable<CreatedIssue> =>
  vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("GitHub: {0}", repoLabel(request.repo)) },
    async (progress) => {
      progress.report({ message: vscode.l10n.t("Creating the issue…") });
      const project = await resolveProject(client, request.repo, projectValue);
      const labels = await labelsFor(client, request);
      const { body } = issueBody(request.repo, request.items);
      const meta = request.matches[0]?.meta;
      const created = await createOne(client, { title, body, labels }, project, {
        status: meta?.status,
        priority: meta?.priority,
        due: meta?.due,
      });
      logInfo(`Created issue #${created.number} in ${repoLabel(request.repo)}`);
      return created;
    },
  );

/**
 * Signs in and runs `make`, once more after a fresh sign-in when GitHub
 * refuses the old one. Errors are shown here; undefined means no issue.
 * `fallback` is offered on an error, for the quick path's browser form.
 */
export const createSignedIn = async (
  repo: GitHubRepo,
  make: (client: GitHubClient) => Thenable<CreatedIssue>,
  fallback?: () => Promise<void>,
  options: SignInOptions = {},
): Promise<CreatedIssue | undefined> => {
  let client = await clientFor(repo, options);
  if (!client) {
    void vscode.window.showInformationMessage(vscode.l10n.t("GitHub sign-in was cancelled. No issue was created."));
    return undefined;
  }
  try {
    try {
      return await make(client);
    } catch (error) {
      if (!isAuthError(error)) {
        throw error;
      }
      const again = vscode.l10n.t("Sign In Again");
      const choice = await vscode.window.showWarningMessage(describeError(error, repo), again);
      client = choice === again ? await clientFor(repo, { ...options, fresh: true }) : undefined;
      if (!client) {
        return undefined;
      }
      return await make(client);
    }
  } catch (error) {
    logError("Creating the GitHub issue failed", error);
    if (!fallback) {
      void vscode.window.showErrorMessage(describeError(error, repo));
      return undefined;
    }
    const browser = vscode.l10n.t("Use Browser Form");
    const choice = await vscode.window.showErrorMessage(describeError(error, repo), browser);
    if (choice === browser) {
      await fallback();
    }
    return undefined;
  }
};

/**
 * Writes `#number` into the TODOs when the issue went to their repository,
 * then says so with an **Open Issue** button.
 */
export const announceIssue = async (request: ApiIssueRequest, repo: GitHubRepo, created: CreatedIssue): Promise<void> => {
  const ownRepo = sameRepo(repo, request.repo);
  const linked = ownRepo && request.matches.some((match) => match.kind === "tag") ? await linkIssue(request.matches, created.number) : 0;
  const openIssue = vscode.l10n.t("Open Issue");
  const summary =
    linked > 0
      ? vscode.l10n.t("Created #{0} in {1} and added it to the TODO.", created.number, repoLabel(repo))
      : vscode.l10n.t("Created #{0} in {1}.", created.number, repoLabel(repo));
  void vscode.window.showInformationMessage(summary, openIssue).then(async (choice) => {
    if (choice === openIssue && created.url) {
      await vscode.env.openExternal(vscode.Uri.parse(created.url));
    }
  });
  if (linked > 0) {
    await offerTicketUrl(repo, created.number, request.ticketUrl());
  }
};

/** Entry point for `api` mode. */
export const createWithApi = async (request: ApiIssueRequest, drafts: IssueDrafts): Promise<void> => {
  if (request.matches.length > MAX_SUB_ISSUES) {
    const browser = vscode.l10n.t("Use Browser Form");
    const choice = await vscode.window.showWarningMessage(
      vscode.l10n.t(
        "{0} TODOs are selected. Pick at most {1} to make one sub-issue each, or use the browser form for one issue with a checklist.",
        request.matches.length,
        MAX_SUB_ISSUES,
      ),
      browser,
    );
    if (choice === browser) {
      await request.openBrowser();
    }
    return;
  }
  const answer = await askTitle(request.repo, request.title, request.matches.length);
  if (!answer) {
    return;
  }
  if (answer.action === "browser") {
    await request.openBrowser();
    return;
  }
  if (answer.action === "draft") {
    await drafts.open(request, answer.title || request.title);
    return;
  }
  const first = request.matches[0];
  const projectValue = configuredProject(first?.workspaceFolder ? vscode.Uri.file(first.workspaceFolder) : undefined);
  if (request.matches.length > 1 && first) {
    await createWithSubIssues({
      request,
      repo: request.repo,
      parent: {
        title: answer.title,
        body: parentBody(request.items),
        labels: quickLabels(configuredLabels(first), sharedLabels(request.matches), "", []),
        assignees: [],
      },
      children: request.items.map((item, index) => ({ key: index + 1, title: issueTitle(item) })),
      project: projectValue || undefined,
      due: latestDue(request.matches.map((match) => match.meta?.due)),
      progress: { children: new Map() },
      fromDraft: false,
    });
    return;
  }
  const created = await createSignedIn(
    request.repo,
    (client) => create(client, request, answer.title, projectValue),
    request.openBrowser,
    { project: !!projectValue },
  );
  if (created) {
    await announceIssue(request, request.repo, created);
  }
};
