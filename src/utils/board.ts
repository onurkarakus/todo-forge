/**
 * The model behind the project board: filter, grouping, the table's fields
 * and the timeline's layout. Pure, so it is tested without VS Code; the webview only draws it.
 */

import { parseRepositorySetting, type GitHubRepo } from "./github";
import type { BoardField, BoardItem } from "./githubApi";

export type BoardViewKind = "board" | "table" | "timeline";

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

/** Grouping choices: Status first, the other single-select and iteration fields, milestone, or none. */
export const groupChoices = (fields: readonly BoardField[]): string[] => {
  const names = fields.filter((field) => field.type === "singleSelect" || field.type === "iteration").map((field) => field.name);
  const status = names.find((name) => name.toLowerCase() === "status");
  return [...(status ? [status, ...names.filter((name) => name !== status)] : names), "milestone", "none"];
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

export interface TimelineRow {
  item: BoardItem;
  start: string;
  end: string;
  /** Percent of the visible range. */
  left: number;
  width: number;
  /** Only one date is known, so the bar is a dot. */
  single: boolean;
}

export interface TimelineModel {
  startField?: string;
  endField?: string;
  from: string;
  to: string;
  months: { label: string; left: number; width: number }[];
  /** Where today is, in percent of the range. */
  today: number;
  rows: TimelineRow[];
  /** Items without any date, counted under the chart. */
  undated: BoardItem[];
}

const START_FIELD = /start|begin/i;
const END_FIELD = /due|end|target|deadline|finish/i;
const DAY_MS = 86_400_000;

const dayNumber = (iso: string): number => Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
const isoOf = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);
const monthStart = (day: number, add = 0): number => {
  const date = new Date(day * DAY_MS);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + add, 1) / DAY_MS;
};
const isDate = (value: string | undefined): value is string => value !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(dayNumber(value));

/** The start and end date fields: names like "Start date" and "Target date", else an iteration, else the one date field. */
export const timelineFields = (fields: readonly BoardField[]): { start?: string; end?: string } => {
  const dates = fields.filter((field) => field.type === "date");
  const start = dates.find((field) => START_FIELD.test(field.name))?.name;
  const end = dates.find((field) => field.name !== start && END_FIELD.test(field.name))?.name;
  if (start || end) {
    return { start, end };
  }
  const iteration = fields.find((field) => field.type === "iteration")?.name;
  if (iteration) {
    return { start: `${iteration}:start`, end: `${iteration}:end` };
  }
  return { start: undefined, end: dates[0]?.name };
};

/**
 * Bars from each item's start to its end date, sorted by start, over whole
 * months from the earliest date (or today) to the latest (or today).
 * An item with only one date is a dot; one with none is listed as undated.
 */
export const timelineModel = (
  items: readonly BoardItem[],
  fields: readonly BoardField[],
  today: string,
  monthName: (month: number, year: number) => string,
): TimelineModel => {
  const { start: startField, end: endField } = timelineFields(fields);
  const dated: { item: BoardItem; start: string; end: string; single: boolean }[] = [];
  const undated: BoardItem[] = [];
  for (const item of items) {
    const start = startField ? fieldValue(item, startField) : undefined;
    const end = endField ? fieldValue(item, endField) : undefined;
    const first = isDate(start) ? start : undefined;
    const last = isDate(end) ? end : undefined;
    if (!first && !last) {
      undated.push(item);
      continue;
    }
    const a = first ?? last ?? "";
    const b = last ?? first ?? "";
    dated.push({ item, start: a <= b ? a : b, end: a <= b ? b : a, single: !first || !last });
  }
  dated.sort((x, y) => x.start.localeCompare(y.start) || x.end.localeCompare(y.end));
  const todayDay = dayNumber(today);
  const days = dated.flatMap((row) => [dayNumber(row.start), dayNumber(row.end)]);
  const from = monthStart(Math.min(...days, todayDay));
  const to = monthStart(Math.max(...days, todayDay), 1) - 1;
  const span = to - from + 1;
  const percent = (day: number): number => Math.round(((day - from) / span) * 10000) / 100;
  const months: TimelineModel["months"] = [];
  for (let day = from; day <= to; day = monthStart(day, 1)) {
    const date = new Date(day * DAY_MS);
    months.push({ label: monthName(date.getUTCMonth(), date.getUTCFullYear()), left: percent(day), width: percent(monthStart(day, 1)) - percent(day) });
  }
  return {
    startField,
    endField,
    from: isoOf(from),
    to: isoOf(to),
    months,
    today: percent(todayDay),
    rows: dated.map((row) => ({
      ...row,
      left: percent(dayNumber(row.start)),
      // A bar ends at the end of its last day, and is never too thin to see.
      width: Math.max(0.6, Math.round((percent(dayNumber(row.end) + 1) - percent(dayNumber(row.start))) * 100) / 100),
    })),
    undated,
  };
};
