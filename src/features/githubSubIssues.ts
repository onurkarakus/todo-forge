import * as vscode from "vscode";

import { type ApiIssueRequest, configuredLabels } from "./githubCreate";
import { linkIssues, offerTicketUrl, type IssueLink } from "./githubLink";
import { placeIssue, resolveProject, showProjectWarnings } from "./githubProject";
import { clientFor, describeError, isAuthError, repoAssignees, repoLabelNames } from "./githubSession";

import { logError, logInfo } from "../logger";
import { repoLabel, sameRepo, singleIssueBody, type GitHubRepo } from "../utils/github";
import { findByName, GitHubApiError, type GitHubClient, type ProjectInfo } from "../utils/githubApi";
import { looksLikeLogin, milestoneNumber } from "../utils/issueDraft";
import { assignableOnly, runPlan, type ChildSpec, type IssueSpec, type PlanProgress, type PlanResult } from "../utils/issuePlan";
import { placement, withDueLine, type ProjectPlacement } from "../utils/projectFields";

/**
 * Several TODOs in `api` mode: a parent issue with one GitHub sub-issue per
 * TODO. Each TODO gets its own issue number. If GitHub stops halfway, what
 * was made stays, and the draft can be sent again for the rest.
 */

/** A TODO that becomes a sub-issue: its place in the selection (from 1) and its title. */
export interface ChosenChild {
  key: number;
  title: string;
}

export interface SubIssueJob {
  request: ApiIssueRequest;
  repo: GitHubRepo;
  parent: IssueSpec;
  children: readonly ChosenChild[];
  milestone?: string;
  /** `owner/number`; the parent and every sub-issue are added to it. */
  project?: string;
  /** The parent's Status as written in the draft; sub-issues without a `~status` take it too. */
  status?: string;
  /** The parent's due date. */
  due?: string;
  /** Kept by the draft between tries. */
  progress: PlanProgress;
  /** From the draft: a failed run can be sent again from there. */
  fromDraft: boolean;
}

/** Milestone title to number; a missing one stops before anything is made. */
export const resolveMilestone = async (client: GitHubClient, repo: GitHubRepo, title: string | undefined): Promise<number | undefined> => {
  if (!title) {
    return undefined;
  }
  const number = milestoneNumber(await client.listMilestones(), title);
  if (number === undefined) {
    throw new GitHubApiError("validation", vscode.l10n.t("{0} has no milestone named \"{1}\".", repoLabel(repo), title), 422);
  }
  return number;
};

/** Lists that only add to an issue; when GitHub will not give them, the issue is made without. */
const optional = async <T>(load: () => Promise<T>, fallback: T, what: string): Promise<T> => {
  try {
    return await load();
  } catch (error) {
    if (isAuthError(error)) {
      throw error;
    }
    logError(`Reading ${what} failed; going on without it`, error);
    return fallback;
  }
};

/**
 * One sub-issue per chosen TODO: its own body, its `#labels` plus the
 * configured ones, its tag when the repository has that label, and its owner
 * when GitHub can assign them.
 */
interface PlannedChild extends ChildSpec {
  place?: ProjectPlacement;
}

const childSpecs = async (client: GitHubClient, job: SubIssueJob, project: ProjectInfo | undefined): Promise<PlannedChild[]> => {
  const { request, repo } = job;
  const chosen = job.children.flatMap((child) => {
    const match = request.matches[child.key - 1];
    const item = request.items[child.key - 1];
    return match && item ? [{ child, match, item }] : [];
  });
  const needsLabels = chosen.some(({ match }) => match.kind === "tag");
  const needsAssignees = chosen.some(({ match }) => looksLikeLogin(match.meta?.owner));
  const existing = needsLabels ? await optional(() => repoLabelNames(client, repo), [], "labels") : [];
  const assignable = needsAssignees ? await optional(() => repoAssignees(client, repo), [], "assignees") : [];
  return chosen.map(({ child, match, item }) => {
    const labels: string[] = [];
    const tagLabel = match.kind === "tag" ? findByName(existing, match.tag) : undefined;
    for (const label of [...configuredLabels(match), ...(match.meta?.labels ?? []), ...(tagLabel ? [tagLabel] : [])]) {
      if (!labels.some((other) => other.toLowerCase() === label.toLowerCase())) {
        labels.push(label);
      }
    }
    const owner = match.meta?.owner;
    // A sub-issue keeps its own status, priority and due date, and takes the parent's status when it has none.
    const place = project
      ? placement(project, { status: match.meta?.status ?? job.status, priority: match.meta?.priority, due: match.meta?.due })
      : undefined;
    if (place?.priorityLabel && !labels.some((label) => label.toLowerCase() === place.priorityLabel?.toLowerCase())) {
      labels.push(place.priorityLabel);
    }
    return {
      key: String(child.key),
      title: child.title,
      body: singleIssueBody(repo, item),
      labels,
      assignees: looksLikeLogin(owner) ? assignableOnly([owner], assignable) : [],
      place,
    };
  });
};

const run = (client: GitHubClient, job: SubIssueJob, warnings: string[]): Thenable<PlanResult> =>
  vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("GitHub: {0}", repoLabel(job.repo)) },
    async (progress) => {
      progress.report({ message: vscode.l10n.t("Creating the issue…") });
      let last = 0;
      try {
        const milestone = await resolveMilestone(client, job.repo, job.milestone);
        const project = await resolveProject(client, job.repo, job.project, job.status);
        const children = await childSpecs(client, job, project);
        const parentPlace = project ? placement(project, { status: job.status, due: job.due }) : undefined;
        const parent: IssueSpec = {
          ...job.parent,
          body: parentPlace?.dueInBody === false ? job.parent.body : withDueLine(job.parent.body, job.due),
        };
        const places = new Map(children.map((child) => [child.key, child.place]));
        return await runPlan(client, { parent, children, milestone }, job.progress, {
          onStep: (done, total) => {
            if (done < total) {
              progress.report({ message: vscode.l10n.t("Creating sub-issue {0} of {1}…", done + 1, total), increment: ((done - last) * 100) / total });
              last = done;
            }
          },
          onCreated: async (issue, key) => {
            const place = key === undefined ? parentPlace : places.get(key);
            if (project && place) {
              warnings.push(...(await placeIssue(client, project, issue, place)));
            }
          },
        });
      } catch (error) {
        return { ...job.progress, unlinked: [], error };
      }
    },
  );

/** Creates the issues, writes each number into its TODO and says how it went. Returns true when every issue exists. */
export const createWithSubIssues = async (job: SubIssueJob): Promise<boolean> => {
  const { repo, request } = job;
  const project = !!job.project;
  let client = await clientFor(repo, { project });
  if (!client) {
    void vscode.window.showInformationMessage(vscode.l10n.t("GitHub sign-in was cancelled. No issue was created."));
    return false;
  }
  const warnings: string[] = [];
  let result = await run(client, job, warnings);
  if (result.error && isAuthError(result.error)) {
    const again = vscode.l10n.t("Sign In Again");
    const choice = await vscode.window.showWarningMessage(describeError(result.error, repo), again);
    client = choice === again ? await clientFor(repo, { fresh: true, project }) : undefined;
    if (client) {
      result = await run(client, job, warnings);
    }
  }

  // Numbers go into the TODOs only when the issues are in the TODOs' own repository.
  const links: IssueLink[] = [];
  if (sameRepo(repo, request.repo)) {
    for (const [key, issue] of result.children) {
      const match = request.matches[Number(key) - 1];
      if (match) {
        links.push({ match, number: issue.number });
      }
    }
  }
  const linked = links.length > 0 ? await linkIssues(links) : 0;

  const parent = result.parent;
  const wanted = job.children.length;
  const made = result.children.size;
  const openIssue = vscode.l10n.t("Open Issue");
  const open = async (choice: string | undefined): Promise<void> => {
    if (choice === openIssue && parent?.url) {
      await vscode.env.openExternal(vscode.Uri.parse(parent.url));
    }
  };
  if (parent) {
    logInfo(`Created issue #${parent.number} with ${made} of ${wanted} sub-issues in ${repoLabel(repo)}`);
  }
  showProjectWarnings(warnings);
  if (result.linkRefused !== undefined && parent) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t("GitHub did not link the sub-issues ({0}). Each of them says \"Part of #{1}\" instead.", result.linkRefused, parent.number),
    );
  }
  if (result.error) {
    logError("Creating the GitHub issues failed", result.error);
    const reason = describeError(result.error, repo);
    if (!parent) {
      if (job.fromDraft) {
        void vscode.window.showErrorMessage(reason);
      } else {
        const browser = vscode.l10n.t("Use Browser Form");
        if ((await vscode.window.showErrorMessage(reason, browser)) === browser) {
          await request.openBrowser();
        }
      }
      return false;
    }
    const text = job.fromDraft
      ? vscode.l10n.t("Created #{0} and {1} of {2} sub-issues, then stopped: {3} Select Create Issue again for the rest.", parent.number, made, wanted, reason)
      : vscode.l10n.t("Created #{0} and {1} of {2} sub-issues, then stopped: {3}", parent.number, made, wanted, reason);
    void vscode.window.showErrorMessage(text, openIssue).then(open);
    return false;
  }
  if (!parent) {
    return false;
  }
  const summary =
    linked > 0
      ? vscode.l10n.t("Created #{0} with {1} sub-issues in {2}. {3} TODOs now carry their issue number.", parent.number, made, repoLabel(repo), linked)
      : vscode.l10n.t("Created #{0} with {1} sub-issues in {2}.", parent.number, made, repoLabel(repo));
  void vscode.window.showInformationMessage(summary, openIssue).then(open);
  const first = links[0];
  if (first && linked > 0) {
    await offerTicketUrl(repo, first.number, request.ticketUrl());
  }
  return true;
};
