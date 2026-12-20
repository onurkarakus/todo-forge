/**
 * Which project field values a new issue gets. Pure: the project's fields
 * are passed in, and the writes come back as a list for the caller to send.
 */

import type { ProjectInfo, ProjectOption } from "./githubApi";

/** Letters and digits only, so "In Progress", "in-progress" and "🏗 In progress" compare equal. */
const plainName = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** TodoForge statuses and the names projects often give them. */
const STATUS_ALIASES: Record<string, readonly string[]> = {
  todo: ["todo", "to do", "ready"],
  backlog: ["backlog"],
  doing: ["in progress", "doing", "in review"],
  done: ["done", "closed", "complete", "completed"],
};

const PRIORITY_ALIASES: Record<string, readonly string[]> = {
  high: ["high", "p1", "urgent", "p0"],
  medium: ["medium", "p2", "normal"],
  low: ["low", "p3"],
};

/** The option with the same name, else the first option matching one of its usual names. */
const optionFor = (options: readonly ProjectOption[], wanted: string, aliases: Record<string, readonly string[]>): ProjectOption | undefined => {
  const key = plainName(wanted);
  const exact = options.find((option) => plainName(option.name) === key);
  if (exact) {
    return exact;
  }
  for (const alias of aliases[wanted.toLowerCase()] ?? []) {
    const found = options.find((option) => plainName(option.name) === plainName(alias));
    if (found) {
      return found;
    }
  }
  return undefined;
};

export const statusOption = (options: readonly ProjectOption[], status: string): ProjectOption | undefined =>
  optionFor(options, status, STATUS_ALIASES);

export const priorityOption = (options: readonly ProjectOption[], priority: string): ProjectOption | undefined =>
  optionFor(options, priority, PRIORITY_ALIASES);

export type FieldWrite = { field: string; option: string } | { field: string; date: string };

export interface ProjectValues {
  /** A written Status, or the TODO's `~status`. */
  status?: string;
  /** `high`, `medium` or `low`. */
  priority?: string;
  /** YYYY-MM-DD. */
  due?: string;
}

export interface ProjectPlacement {
  writes: FieldWrite[];
  /** Set when the project has no Priority field: the priority goes on the issue as this label. */
  priorityLabel?: string;
  /** The due date has no date field to go to; the caller keeps it in the body. */
  dueInBody: boolean;
}

/**
 * The field writes for one issue. Without a status the issue goes to Backlog
 * when the project has it. A status the project does not have is left out,
 * so the issue lands in the project's default column.
 */
export const placement = (project: ProjectInfo, values: ProjectValues): ProjectPlacement => {
  const writes: FieldWrite[] = [];
  if (project.status) {
    const option = statusOption(project.status.options, values.status?.trim() || "backlog");
    if (option) {
      writes.push({ field: project.status.id, option: option.id });
    }
  }
  let priorityLabel: string | undefined;
  if (values.priority) {
    const option = project.priority ? priorityOption(project.priority.options, values.priority) : undefined;
    if (option && project.priority) {
      writes.push({ field: project.priority.id, option: option.id });
    } else if (!project.priority) {
      priorityLabel = `priority: ${values.priority}`;
    }
  }
  if (values.due && project.due) {
    writes.push({ field: project.due.id, date: values.due });
  }
  return { writes, priorityLabel, dueInBody: !!values.due && !project.due };
};

/** Adds "Due: YYYY-MM-DD" to a body that does not mention the date yet. */
export const withDueLine = (body: string, due: string | undefined): string =>
  !due || body.includes(due) ? body : `${body.trimEnd()}\n\nDue: ${due}`;
