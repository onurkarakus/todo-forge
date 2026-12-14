/**
 * The `newissue.md` draft: a title line, field lines, the body and, for
 * several TODOs, a sub-issue checklist. Pure: formatting and parsing only.
 *
 * ```
 * Cache the lookup
 *
 * Repository: octo-org/octo-repo
 * Assignees: onur
 * Labels: todo, tech debt
 * Milestone:
 * Projects: octo-org/1
 * Status:
 * Due: 2026-12-20
 *
 * Body…
 *
 * ## Sub-issues
 * - [x] First TODO <!-- todo:1 src/a.ts:3 -->
 * ```
 */

import { parseRepositorySetting, type GitHubRepo } from "./github";
import { parseProject } from "./githubApi";

export interface DraftSubIssue {
  /** Index of the TODO in the selection, 1-based. */
  key: number;
  included: boolean;
  title: string;
  /** Where the TODO is, shown in the hidden marker only. */
  location?: string;
}

export interface DraftFields {
  title: string;
  repository: string;
  assignees: readonly string[];
  labels: readonly string[];
  milestone: string;
  project: string;
  status: string;
  due: string;
  body: string;
  subIssues?: readonly DraftSubIssue[];
}

export interface ParsedDraft {
  fields: DraftFields;
  repo?: GitHubRepo;
  /** Problems to fix before the issue can be created; empty when the draft is fine. */
  errors: string[];
}

export type DraftField = "repository" | "assignees" | "labels" | "milestone" | "project" | "status" | "due";

/** Field line names, in the order they are written. */
export const DRAFT_FIELDS: readonly { key: DraftField; name: string; hint: string }[] = [
  { key: "repository", name: "Repository", hint: "owner/repo, or https://host/owner/repo for GitHub Enterprise" },
  { key: "assignees", name: "Assignees", hint: "Comma-separated usernames, either @username or just username" },
  { key: "labels", name: "Labels", hint: "Comma-separated labels" },
  { key: "milestone", name: "Milestone", hint: "Milestone title" },
  { key: "project", name: "Projects", hint: "Project as owner/number, for example octo-org/1" },
  { key: "status", name: "Status", hint: "Project status, for example Backlog" },
  { key: "due", name: "Due", hint: "Due date in the project, YYYY-MM-DD" },
];

export const SUB_ISSUES_HEADING = "## Sub-issues";

export const DRAFT_NOTE =
  "<!-- TodoForge: edit the title (first line), the fields and the description. Type / on a field (or at the start of an empty line) to pick a value from GitHub. Select Create Issue in the editor title bar, or press Ctrl+Enter (Cmd+Enter on macOS), to create it. Close this tab to cancel. -->";

const SUB_ISSUES_NOTE = "<!-- Untick a TODO to leave it out. Edit the text to change its title. -->";

const FIELD_LINE = /^(repository|assignees|labels|milestone|projects?|status|due)\s*:[ \t]*(.*)$/i;

const SUB_ISSUE_LINE = /^\s*[-*]\s+\[([ xX])\]\s*(.*?)\s*<!--\s*todo:(\d+)(?:\s+([^>]*?))?\s*-->\s*$/;

const keyOf = (name: string): DraftField => {
  const lower = name.toLowerCase();
  return lower === "projects" ? "project" : (lower as DraftField);
};

export const splitList = (value: string, stripAt = false): string[] => {
  const result: string[] = [];
  for (const part of value.split(",")) {
    const item = (stripAt ? part.trim().replace(/^@/, "") : part.trim()).trim();
    if (item && !result.some((existing) => existing.toLowerCase() === item.toLowerCase())) {
      result.push(item);
    }
  }
  return result;
};

const fieldValue = (fields: DraftFields, key: DraftField): string => {
  switch (key) {
    case "assignees":
      return fields.assignees.join(", ");
    case "labels":
      return fields.labels.join(", ");
    default:
      return fields[key];
  }
};

export const formatDraft = (fields: DraftFields): string => {
  const lines = [fields.title.replace(/\r?\n/g, " "), ""];
  for (const field of DRAFT_FIELDS) {
    const value = fieldValue(fields, field.key);
    lines.push(value ? `${field.name}: ${value}` : `${field.name}: `);
  }
  lines.push("", fields.body.trim());
  if (fields.subIssues && fields.subIssues.length > 0) {
    lines.push("", SUB_ISSUES_HEADING, SUB_ISSUES_NOTE);
    for (const item of fields.subIssues) {
      const where = item.location ? ` ${item.location.replace(/-->/g, "")}` : "";
      lines.push(`- [${item.included ? "x" : " "}] ${item.title.replace(/\r?\n/g, " ")} <!-- todo:${item.key}${where} -->`);
    }
  }
  lines.push("", DRAFT_NOTE, "");
  return lines.join("\n");
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const validDate = (value: string): boolean => {
  if (!ISO_DATE.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

/** Removes TodoForge's own instruction comments; other HTML comments stay in the body. */
const stripNotes = (text: string): string => text.replace(/<!--\s*(?:TodoForge:|Untick a TODO)[\s\S]*?-->/g, "");

export const parseDraft = (text: string, expectSubIssues = false): ParsedDraft => {
  const lines = stripNotes(text.replace(/\r\n/g, "\n")).split("\n");
  const errors: string[] = [];
  let index = 0;
  while (index < lines.length && (lines[index] ?? "").trim() === "") {
    index += 1;
  }
  // An empty title line may be gone; then the first line is already a field line.
  const firstLine = (lines[index] ?? "").trim();
  const title = FIELD_LINE.test(firstLine) ? "" : firstLine;
  if (title) {
    index += 1;
  }
  const fields: DraftFields = {
    title,
    repository: "",
    assignees: [],
    labels: [],
    milestone: "",
    project: "",
    status: "",
    due: "",
    body: "",
  };
  while (index < lines.length && (lines[index] ?? "").trim() === "") {
    index += 1;
  }
  for (; index < lines.length; index += 1) {
    const found = FIELD_LINE.exec((lines[index] ?? "").trim());
    if (!found) {
      break;
    }
    const key = keyOf(found[1] ?? "");
    const value = (found[2] ?? "").trim();
    if (key === "assignees") {
      fields.assignees = splitList(value, true);
    } else if (key === "labels") {
      fields.labels = splitList(value);
    } else {
      fields[key] = value;
    }
  }

  let bodyLines = lines.slice(index);
  if (expectSubIssues) {
    const heading = bodyLines.map((line) => line.trim().toLowerCase()).lastIndexOf(SUB_ISSUES_HEADING.toLowerCase());
    const subIssues: DraftSubIssue[] = [];
    if (heading >= 0) {
      for (const line of bodyLines.slice(heading + 1)) {
        const item = SUB_ISSUE_LINE.exec(line);
        if (item) {
          subIssues.push({
            key: Number(item[3]),
            included: (item[1] ?? " ").toLowerCase() === "x",
            title: (item[2] ?? "").trim(),
            location: item[4]?.trim() || undefined,
          });
        }
      }
      bodyLines = bodyLines.slice(0, heading);
    }
    fields.subIssues = subIssues;
    if (!subIssues.some((item) => item.included)) {
      errors.push("Tick at least one TODO under ## Sub-issues.");
    }
    for (const item of subIssues) {
      if (item.included && !item.title) {
        errors.push(`Sub-issue ${item.key} has no title.`);
      }
    }
  }
  fields.body = bodyLines.join("\n").trim();

  if (!fields.title) {
    errors.push("Write the issue title on the first line.");
  }
  const repo = parseRepositorySetting(fields.repository);
  if (!repo) {
    errors.push("Repository should be owner/repo, or https://host/owner/repo for GitHub Enterprise.");
  }
  if (fields.project && !parseProject(fields.project)) {
    errors.push("Projects should be owner/number, for example octo-org/1.");
  }
  if (fields.due && !validDate(fields.due)) {
    errors.push("Due should be a date such as 2026-12-31.");
  }
  if ((fields.status || fields.due) && !fields.project) {
    // Not an error: the due date also stays in the body. Status needs a project.
    if (fields.status) {
      errors.push("Status is a project field. Set Projects too, or clear Status.");
    }
  }
  return { fields, repo, errors };
};

/** Which field line the cursor is on, for completion. */
export const fieldAt = (line: string): { key: DraftField; valueStart: number } | undefined => {
  const found = /^(\s*)(repository|assignees|labels|milestone|projects?|status|due)\s*:[ \t]*/i.exec(line);
  if (!found) {
    return undefined;
  }
  return { key: keyOf(found[2] ?? ""), valueStart: found[0].length };
};

/** Up to `radius` lines on each side of `line`, fenced as code. Empty edge lines are dropped. */
export const codeContext = (lines: readonly string[], line: number, language: string, radius = 3): string => {
  const start = Math.max(0, line - radius);
  const end = Math.min(lines.length - 1, line + radius);
  const picked = lines.slice(start, end + 1).map((value) => (value.length > 200 ? `${value.slice(0, 199)}…` : value));
  while (picked.length > 0 && (picked[0] ?? "").trim() === "") {
    picked.shift();
  }
  while (picked.length > 0 && (picked[picked.length - 1] ?? "").trim() === "") {
    picked.pop();
  }
  if (picked.length === 0) {
    return "";
  }
  const text = picked.join("\n");
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((found) => found[0].length));
  const fence = "`".repeat(longest + 1);
  const lang = /^[\w#+-]+$/.test(language) ? language : "";
  return `${fence}${lang}\n${text}\n${fence}`;
};
