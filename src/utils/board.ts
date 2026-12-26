/**
 * The model behind the project board: filter, columns and the table's
 * fields. Pure, so it is tested without VS Code; the webview only draws it.
 */

import { parseRepositorySetting, type GitHubRepo } from "./github";
import type { BoardField, BoardItem } from "./githubApi";

export type BoardViewKind = "board" | "table";

export interface FilterTerm {
  key: string;
  value: string;
  negate: boolean;
}

/** `status:Done label:bug -is:closed "some words"`; keys are case-insensitive. */
export const parseBoardFilter = (text: string): FilterTerm[] => {
  const tokens = text.match(/-?(?:[\w-]+:)?"[^"]*"|\S+/g) ?? [];
  return tokens.map((token) => {
    let rest = token;
    let negate = false;
    if (rest.startsWith("-") && rest.length > 1) {
      negate = true;
      rest = rest.slice(1);
    }
    const keyed = /^([\w-]+):(.*)$/.exec(rest);
    const strip = (value: string): string => value.replace(/^"|"$/g, "");
    return keyed ? { key: (keyed[1] ?? "").toLowerCase(), value: strip(keyed[2] ?? ""), negate } : { key: "text", value: strip(rest), negate };
  });
};

const lower = (value: string | undefined): string => (value ?? "").toLowerCase();

/** Field names compared without case, spaces, dashes or underscores: `start-date` finds "Start date". */
const compact = (value: string): string => value.toLowerCase().replace(/[\s_-]+/g, "");

export const fieldValue = (item: BoardItem, name: string): string | undefined => {
  const key = Object.keys(item.fields).find((field) => compact(field) === compact(name));
  return key === undefined ? undefined : item.fields[key];
};

const termMatches = (item: BoardItem, term: FilterTerm): boolean => {
  const value = lower(term.value);
  switch (term.key) {
    case "text":
      return [item.title, item.number === undefined ? "" : `#${item.number}`, item.repository, ...item.labels.map((label) => label.name), ...item.assignees]
        .join("\n")
        .toLowerCase()
        .includes(value);
    case "label":
      return value === "" ? item.labels.length === 0 : item.labels.some((label) => lower(label.name) === value);
    case "assignee":
      return value === "" ? item.assignees.length === 0 : item.assignees.some((login) => lower(login) === value.replace(/^@/, ""));
    case "milestone":
      return value === "" ? !item.milestone : lower(item.milestone) === value;
    case "repo":
      return lower(item.repository).includes(value);
    case "is":
      if (value === "open" || value === "closed" || value === "draft" || value === "merged") {
        return item.state === value;
      }
      if (value === "pr") {
        return item.isPullRequest;
      }
      if (value === "issue") {
        return !item.isPullRequest && item.state !== "draft";
      }
      return false;
    default: {
      // Any project field: `status:Done`, `priority:High`, `iteration:"Sprint 3"`, `start-date:2026-12-01`.
      const found = fieldValue(item, term.key);
      return value === "" ? found === undefined : lower(found) === value;
    }
  }
};

/** Items that match every term; a `-` in front of a term turns it around. */
export const filterBoard = (items: readonly BoardItem[], filter: string): BoardItem[] => {
  const terms = parseBoardFilter(filter);
  return items.filter((item) => terms.every((term) => termMatches(item, term) !== term.negate));
};

export interface BoardGroup {
  name: string;
  /** True for the "no value" group. */
  empty: boolean;
  items: BoardItem[];
}

/** The field the board's columns come from: Status when the project has it, else the first single select. */
export const columnField = (fields: readonly BoardField[]): string | undefined => {
  const selects = fields.filter((field) => field.type === "singleSelect");
  return (selects.find((field) => field.name.toLowerCase() === "status") ?? selects[0])?.name;
};

/**
 * Items by a field's value, in the field's option order (empty columns
 * included, as on GitHub), with the items that have no value last.
 * `none` keeps them all in one group.
 */
export const groupBoard = (items: readonly BoardItem[], by: string | undefined, fields: readonly BoardField[]): BoardGroup[] => {
  if (!by || by === "none") {
    return [{ name: "", empty: false, items: [...items] }];
  }
  const valueOf = (item: BoardItem): string | undefined => (by === "milestone" ? item.milestone : fieldValue(item, by));
  const field = fields.find((entry) => entry.name.toLowerCase() === by.toLowerCase());
  const groups = new Map<string, BoardItem[]>((field?.options ?? []).map((name) => [name, []]));
  const missing: BoardItem[] = [];
  for (const item of items) {
    const value = valueOf(item);
    if (!value) {
      missing.push(item);
      continue;
    }
    const list = groups.get(value) ?? [];
    list.push(item);
    groups.set(value, list);
  }
  const result: BoardGroup[] = [...groups.entries()].map(([name, list]) => ({ name, empty: false, items: list }));
  if (by === "milestone" || field?.type === "iteration") {
    result.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }
  if (missing.length > 0) {
    result.push({ name: "", empty: true, items: missing });
  }
  return result;
};

/** Fields GitHub shows by its own name; the table has its own columns for them. */
const BUILT_IN = new Set(["title", "assignees", "labels", "repository", "milestone", "linked pull requests", "reviewers", "parent issue", "sub-issues progress"]);

/** The table's project columns: every field with values the table can show. */
export const tableColumns = (fields: readonly BoardField[]): string[] =>
  fields.filter((field) => field.type !== "other" && !BUILT_IN.has(field.name.toLowerCase())).map((field) => field.name);

/** `owner/name#12` from a board item, on the same GitHub as the workspace's repository. */
export const issueTarget = (value: string, base: GitHubRepo): { repo: GitHubRepo; number: number } | undefined => {
  const found = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(value);
  if (!found) {
    return undefined;
  }
  const repo = parseRepositorySetting(base.base === "https://github.com" ? (found[1] ?? "") : `${base.base}/${found[1] ?? ""}`);
  return repo ? { repo, number: Number(found[2]) } : undefined;
};

/** Only pages on the same GitHub open in the browser. */
export const sameHostUrl = (value: string, base: GitHubRepo): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === new URL(base.base).origin;
  } catch {
    return false;
  }
};
