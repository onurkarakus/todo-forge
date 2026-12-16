import * as vscode from "vscode";

import { linkIssue, offerTicketUrl } from "./githubLink";
import { clientFor, describeError, isAuthError, repoLabelNames } from "./githubSession";

import { logError, logInfo } from "../logger";
import type { TodoMatch } from "../types";
import { issueBody, repoLabel, type GitHubRepo, type IssueItem } from "../utils/github";
import { quickLabels, type CreatedIssue, type GitHubClient } from "../utils/githubApi";

/**
 * **Create GitHub Issue…** in `api` mode: one title box, Enter creates the
 * issue with VS Code's GitHub sign-in and writes `#number` into the TODO.
 * The globe button falls back to the browser form. Requests start only here,
 * from the user's action.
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

type TitleAnswer = { action: "create" | "browser"; title: string } | undefined;

/** The title box: Enter creates the issue, the globe opens the browser form instead. */
const askTitle = (repo: GitHubRepo, initial: string, count: number): Promise<TitleAnswer> =>
  new Promise<TitleAnswer>((resolve) => {
    const box = vscode.window.createInputBox();
    const browser: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon("globe"), tooltip: vscode.l10n.t("Open in Browser Instead") };
    box.title =
      count > 1
        ? vscode.l10n.t("Create Issue in {0} for {1} TODOs", repoLabel(repo), count)
        : vscode.l10n.t("Create Issue in {0}", repoLabel(repo));
    box.value = initial;
    box.placeholder = vscode.l10n.t("Issue title");
    box.prompt = vscode.l10n.t("Press Enter to create the issue, or Escape to cancel.");
    box.buttons = [browser];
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
    box.onDidTriggerButton(() => {
      answer = { action: "browser", title: box.value.trim() };
      box.hide();
    });
    box.onDidHide(() => {
      box.dispose();
      resolve(answer);
    });
    box.show();
  });

const configuredLabels = (match: TodoMatch): string[] => {
  const folder = match.workspaceFolder ? vscode.Uri.file(match.workspaceFolder) : undefined;
  const labels = vscode.workspace.getConfiguration("todoforge", folder).get<unknown>("github.labels");
  return Array.isArray(labels) ? labels.filter((label): label is string => typeof label === "string" && label.trim() !== "") : [];
};

/** Labels every selected TODO shares, so one issue for several TODOs does not take one TODO's labels. */
const sharedLabels = (matches: readonly TodoMatch[]): string[] => {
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

const create = (client: GitHubClient, request: ApiIssueRequest, title: string): Thenable<CreatedIssue> =>
  vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("GitHub: {0}", repoLabel(request.repo)) },
    async (progress) => {
      progress.report({ message: vscode.l10n.t("Creating the issue…") });
      const labels = await labelsFor(client, request);
      const { body } = issueBody(request.repo, request.items);
      const created = await client.createIssue({ title, body, labels });
      logInfo(`Created issue #${created.number} in ${repoLabel(request.repo)}`);
      return created;
    },
  );

/** Entry point for `api` mode. */
export const createWithApi = async (request: ApiIssueRequest): Promise<void> => {
  const answer = await askTitle(request.repo, request.title, request.matches.length);
  if (!answer) {
    return;
  }
  if (answer.action === "browser") {
    await request.openBrowser();
    return;
  }
  let client = await clientFor(request.repo);
  if (!client) {
    void vscode.window.showInformationMessage(vscode.l10n.t("GitHub sign-in was cancelled. No issue was created."));
    return;
  }
  let created: CreatedIssue;
  try {
    try {
      created = await create(client, request, answer.title);
    } catch (error) {
      if (!isAuthError(error)) {
        throw error;
      }
      const again = vscode.l10n.t("Sign In Again");
      const choice = await vscode.window.showWarningMessage(describeError(error, request.repo), again);
      client = choice === again ? await clientFor(request.repo, true) : undefined;
      if (!client) {
        return;
      }
      created = await create(client, request, answer.title);
    }
  } catch (error) {
    logError("Creating the GitHub issue failed", error);
    const browser = vscode.l10n.t("Use Browser Form");
    const choice = await vscode.window.showErrorMessage(describeError(error, request.repo), browser);
    if (choice === browser) {
      await request.openBrowser();
    }
    return;
  }

  const linked = request.matches.some((match) => match.kind === "tag") ? await linkIssue(request.matches, created.number) : 0;
  const openIssue = vscode.l10n.t("Open Issue");
  const summary =
    linked > 0
      ? vscode.l10n.t("Created #{0} in {1} and added it to the TODO.", created.number, repoLabel(request.repo))
      : vscode.l10n.t("Created #{0} in {1}.", created.number, repoLabel(request.repo));
  void vscode.window.showInformationMessage(summary, openIssue).then(async (choice) => {
    if (choice === openIssue && created.url) {
      await vscode.env.openExternal(vscode.Uri.parse(created.url));
    }
  });
  if (linked > 0) {
    await offerTicketUrl(request.repo, created.number, request.ticketUrl());
  }
};
