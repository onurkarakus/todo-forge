/**
 * The `NewIssue.md` draft: a title line, field lines and the description.
 * Pure: formatting and parsing only.
 *
 * ```
 * Cache the lookup
 *
 * Repository: octo-org/octo-repo
 * Assignees: onur
 * Labels: todo, tech debt
 * Milestone: v1.7
 *
 * Description…
 * ```
 */

import { MAX_ISSUE_BODY_LENGTH, parseRepositorySetting, type GitHubRepo } from "./github";

export interface DraftFields {
  title: string;
  repository: string;
  assignees: readonly string[];
  labels: readonly string[];
  milestone: string;
  body: string;
}

export interface ParsedDraft {
  fields: DraftFields;
  repo?: GitHubRepo;
  /** Problems to fix before the issue can be created; empty when the draft is fine. */
  errors: string[];
}

export type DraftField = "repository" | "assignees" | "labels" | "milestone";

/** Field lines, in the order they are written, with the hint shown when a line is empty. */
export const DRAFT_FIELDS: readonly { key: DraftField; name: string; hint: string }[] = [
  { key: "repository", name: "Repository", hint: "owner/repo, or https://host/owner/repo for GitHub Enterprise" },
  { key: "assignees", name: "Assignees", hint: "Comma-separated usernames, either @username or just username" },
  { key: "labels", name: "Labels", hint: "Comma-separated labels" },
  { key: "milestone", name: "Milestone", hint: "Milestone title" },
];

export const DRAFT_NOTE =
  "<!-- TodoForge: edit the title (first line), the fields and the description. Type / on a field, or at the start of an empty line, to pick a value from GitHub. Select Create Issue in the editor title bar, or press Ctrl+Enter (Cmd+Enter on macOS), to create it. Close this tab to cancel. -->";

/** Fields with a list from GitHub; Repository is typed. */
export const PICKABLE: readonly DraftField[] = ["assignees", "labels", "milestone"];

/** Fields that take several comma-separated values. */
export const isListField = (key: DraftField): boolean => key === "assignees" || key === "labels";

const FIELD_LINE = /^(repository|assignees|labels|milestone)\s*:[ \t]*(.*)$/i;

/** A GitHub username: letters, digits and single hyphens, up to 39 characters. */
export const looksLikeLogin = (value: string | undefined): value is string =>
  value !== undefined && /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(value);

export const splitList = (value: string, stripAt = false): string[] => {
  const result: string[] = [];
  for (const part of value.split(",")) {
    const item = stripAt ? part.trim().replace(/^@/, "") : part.trim();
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
    lines.push(`${field.name}: ${fieldValue(fields, field.key)}`);
  }
  lines.push("", fields.body.trim(), "", DRAFT_NOTE, "");
  return lines.join("\n");
};

/** Removes TodoForge's own note; other HTML comments stay in the description. */
const stripNote = (text: string): string => text.replace(/<!--\s*TodoForge:[\s\S]*?-->/g, "");

export const parseDraft = (text: string): ParsedDraft => {
  const lines = stripNote(text.replace(/\r\n/g, "\n")).split("\n");
  let index = 0;
  while (index < lines.length && (lines[index] ?? "").trim() === "") {
    index += 1;
  }
  // When the title line was deleted, the first line is already a field line.
  const firstLine = (lines[index] ?? "").trim();
  const title = FIELD_LINE.test(firstLine) ? "" : firstLine;
  if (title) {
    index += 1;
  }
  const fields: DraftFields = { title, repository: "", assignees: [], labels: [], milestone: "", body: "" };
  while (index < lines.length && (lines[index] ?? "").trim() === "") {
    index += 1;
  }
  for (; index < lines.length; index += 1) {
    const found = FIELD_LINE.exec((lines[index] ?? "").trim());
    if (!found) {
      break;
    }
    const key = (found[1] ?? "").toLowerCase() as DraftField;
    const value = (found[2] ?? "").trim();
    if (key === "assignees") {
      fields.assignees = splitList(value, true);
    } else if (key === "labels") {
      fields.labels = splitList(value);
    } else {
      fields[key] = value;
    }
  }
  fields.body = lines.slice(index).join("\n").trim();

  const errors: string[] = [];
  if (!fields.title) {
    errors.push("Write the issue title on the first line.");
  }
  const repo = parseRepositorySetting(fields.repository);
  if (!repo) {
    errors.push("Repository should be owner/repo, or https://host/owner/repo for GitHub Enterprise.");
  }
  const badLogin = fields.assignees.find((login) => !looksLikeLogin(login));
  if (badLogin) {
    errors.push(`"${badLogin}" is not a GitHub username.`);
  }
  if (fields.body.length > MAX_ISSUE_BODY_LENGTH) {
    errors.push("The description is too long for GitHub. Shorten it.");
  }
  return { fields, repo, errors };
};

/** Which field line the text is, and where its value starts. */
export const fieldAt = (line: string): { key: DraftField; valueStart: number } | undefined => {
  const found = /^(\s*)(repository|assignees|labels|milestone)\s*:[ \t]*/i.exec(line);
  if (!found) {
    return undefined;
  }
  return { key: (found[2] ?? "").toLowerCase() as DraftField, valueStart: found[0].length };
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

/** A milestone title to its number; open milestones win over closed ones with the same title. */
export const milestoneNumber = (
  milestones: readonly { number: number; title: string; open: boolean }[],
  title: string,
): number | undefined => {
  const key = title.trim().toLowerCase();
  const same = milestones.filter((milestone) => milestone.title.toLowerCase() === key);
  return (same.find((milestone) => milestone.open) ?? same[0])?.number;
};

/**
 * The part of a field line a suggestion replaces: the whole value for a single
 * field, or the comma-separated item under the cursor for a list (without a
 * leading `@` or spaces). Character offsets on the line.
 */
export const valueRange = (line: string, character: number, list: boolean, valueStart: number): { start: number; end: number } => {
  if (!list) {
    return { start: valueStart, end: line.length };
  }
  const comma = line.slice(0, character).lastIndexOf(",");
  let start = comma >= valueStart ? comma + 1 : valueStart;
  while (start < character && /[\s@]/.test(line[start] ?? "")) {
    start += 1;
  }
  const next = line.indexOf(",", character);
  let end = next >= 0 ? next : line.length;
  while (end > start && /\s/.test(line[end - 1] ?? "")) {
    end -= 1;
  }
  return { start, end: Math.max(start, end) };
};

/** The values already on a field line, lower-cased, to tick them in the picker. */
export const valuesOn = (line: string): string[] => {
  const field = fieldAt(line);
  if (!field) {
    return [];
  }
  return splitList(line.slice(field.valueStart), true).map((value) => value.toLowerCase());
};

/** Whether the text before the cursor is a lone "/", which opens the field menu. */
export const isFieldMenu = (before: string): boolean => before.trim() === "/";
