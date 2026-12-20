import * as vscode from "vscode";

import { projectFor } from "./githubSession";

import { logError } from "../logger";
import type { GitHubRepo } from "../utils/github";
import { GitHubApiError, type CreatedIssue, type GitHubClient, type NewIssue, type ProjectInfo } from "../utils/githubApi";
import { placement, statusOption, withDueLine, type ProjectPlacement, type ProjectValues } from "../utils/projectFields";

/**
 * Adding new issues to a GitHub project (`todoforge.github.project` or the
 * draft's Projects line). Needs the `project` scope, which is only asked for
 * when a project is used.
 */

/** The project from the setting, as `owner/number`; empty when none is set. */
export const configuredProject = (folder: vscode.Uri | undefined): string =>
  (vscode.workspace.getConfiguration("todoforge", folder).get<string>("github.project") ?? "").trim();

/**
 * The project's fields, read before any issue is made, so a wrong project or
 * a Status the project does not have creates nothing.
 */
export const resolveProject = async (
  client: GitHubClient,
  repo: GitHubRepo,
  value: string | undefined,
  writtenStatus?: string,
): Promise<ProjectInfo | undefined> => {
  if (!value) {
    return undefined;
  }
  const project = await projectFor(client, repo, value);
  const wanted = writtenStatus?.trim();
  if (wanted && !project.status) {
    throw new GitHubApiError("validation", vscode.l10n.t("Project {0} has no Status field. Clear Status.", project.title || value));
  }
  if (wanted && project.status && !statusOption(project.status.options, wanted)) {
    throw new GitHubApiError(
      "validation",
      vscode.l10n.t(
        "Status \"{0}\" is not in project {1}. Options: {2}.",
        wanted,
        project.title || value,
        project.status.options.map((option) => option.name).join(", "),
      ),
    );
  }
  return project;
};

/**
 * Adds an issue to the project and sets its fields. The issue already exists,
 * so a failure here does not stop anything: it comes back as a warning.
 */
export const placeIssue = async (
  client: GitHubClient,
  project: ProjectInfo,
  issue: CreatedIssue,
  place: ProjectPlacement,
): Promise<string[]> => {
  let item: string;
  try {
    item = await client.addToProject(project.id, issue.nodeId);
  } catch (error) {
    logError(`Adding #${issue.number} to project ${project.title} failed`, error);
    return [vscode.l10n.t("#{0} was not added to project {1}: {2}", issue.number, project.title, error instanceof Error ? error.message : String(error))];
  }
  const results = await Promise.allSettled(
    place.writes.map((write) =>
      "option" in write
        ? client.setOption(project.id, item, write.field, write.option)
        : client.setDate(project.id, item, write.field, write.date),
    ),
  );
  return results.flatMap((result) => {
    if (result.status === "fulfilled") {
      return [];
    }
    logError(`Setting a project field of #${issue.number} failed`, result.reason);
    const reason: unknown = result.reason;
    return [vscode.l10n.t("A project field of #{0} was not set: {1}", issue.number, reason instanceof Error ? reason.message : String(reason))];
  });
};

/** Shows what went wrong around an issue that was still made, at most three lines. */
export const showProjectWarnings = (warnings: readonly string[]): void => {
  if (warnings.length === 0) {
    return;
  }
  const shown = warnings.slice(0, 3).join(" ");
  const more = warnings.length > 3 ? ` ${vscode.l10n.t("({0} more in the TodoForge output.)", warnings.length - 3)}` : "";
  void vscode.window.showWarningMessage(shown + more);
};

/**
 * Creates one issue and, with a project, adds it there with its Status,
 * Priority and due date. Without a Priority field the priority becomes a
 * label; without a date field the due date stays in the body.
 */
export const createOne = async (
  client: GitHubClient,
  issue: NewIssue,
  project: ProjectInfo | undefined,
  values: ProjectValues,
): Promise<CreatedIssue> => {
  const place = project ? placement(project, values) : undefined;
  const labels = [...(issue.labels ?? [])];
  if (place?.priorityLabel && !labels.some((label) => label.toLowerCase() === place.priorityLabel?.toLowerCase())) {
    labels.push(place.priorityLabel);
  }
  const body = place?.dueInBody === false ? issue.body : withDueLine(issue.body, values.due);
  const created = await client.createIssue({ ...issue, body, labels });
  if (project && place) {
    showProjectWarnings(await placeIssue(client, project, created, place));
  }
  return created;
};
