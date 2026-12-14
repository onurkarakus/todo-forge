/**
 * Pure model for the read-only GitHub Projects views: filter, grouping and
 * the timeline layout. The webview only draws what this returns.
 */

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
    return keyed
      ? { key: (keyed[1] ?? "").toLowerCase(), value: strip(keyed[2] ?? ""), negate }
      : { key: "text", value: strip(rest), negate };
  });
};

const lower = (value: string | undefined): string => (value ?? "").toLowerCase();

const fieldValue = (item: BoardItem, name: string): string | undefined => {
  const key = Object.keys(item.fields).find((field) => field.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : item.fields[key];
};

const compact = (value: string): string => value.toLowerCase().replace(/[\s_-]+/g, "");

const termMatches = (item: BoardItem, term: FilterTerm): boolean => {
  const value = lower(term.value);
  switch (term.key) {
    case "text":
      return [item.title, String(item.number ?? ""), item.repository, ...item.labels.map((label) => label.name), ...item.assignees]
        .join("\n")
        .toLowerCase()
        .includes(value);
    case "label":
      return item.labels.some((label) => lower(label.name) === value);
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
      const name = Object.keys(item.fields).find((field) => compact(field) === compact(term.key));
      const found = name === undefined ? undefined : item.fields[name];
      return value === "" ? found === undefined : lower(found) === value;
    }
  }
};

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

/** Grouping choices: single-select and iteration fields, milestone, or none. */
export const groupChoices = (fields: readonly BoardField[]): string[] => {
  const names = fields.filter((field) => field.type === "singleSelect" || field.type === "iteration").map((field) => field.name);
  const status = names.find((name) => name.toLowerCase() === "status");
  const ordered = status ? [status, ...names.filter((name) => name !== status)] : names;
  return [...ordered, "milestone", "none"];
};

export const groupBoard = (items: readonly BoardItem[], by: string, fields: readonly BoardField[]): BoardGroup[] => {
  if (by === "none") {
    return [{ name: "", empty: false, items: [...items] }];
  }
  const valueOf = (item: BoardItem): string | undefined => (by === "milestone" ? item.milestone : fieldValue(item, by));
  const field = fields.find((entry) => entry.name.toLowerCase() === by.toLowerCase());
  const order = field?.options ?? [];
  const groups = new Map<string, BoardItem[]>();
  for (const name of order) {
    groups.set(name, []);
  }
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
  today?: number;
  rows: TimelineRow[];
  /** Items without any date, listed under the chart. */
  undated: BoardItem[];
}

const START_FIELD = /start|begin/i;
const END_FIELD = /due|end|target|deadline|finish/i;

const dayNumber = (iso: string): number => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const isoOf = (day: number): string => new Date(day * 86_400_000).toISOString().slice(0, 10);

/** Picks a start and an end date field: names like "Start date" and "Target date", or an iteration. */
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
    if (!start && !end) {
      undated.push(item);
      continue;
    }
    const first = start ?? end ?? "";
    const last = end ?? start ?? "";
    dated.push(first <= last ? { item, start: first, end: last, single: !start || !end } : { item, start: last, end: first, single: false });
  }
  dated.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const days = dated.flatMap((row) => [dayNumber(row.start), dayNumber(row.end)]);
  const todayDay = dayNumber(today);
  const minDay = Math.min(...days, todayDay);
  const maxDay = Math.max(...days, todayDay);
  // Whole months around the dates, with at least one month shown.
  const fromDate = new Date(minDay * 86_400_000);
  const from = Date.UTC(fromDate.getUTCFullYear(), fromDate.getUTCMonth(), 1) / 86_400_000;
  const toDate = new Date(maxDay * 86_400_000);
  const to = Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth() + 1, 1) / 86_400_000 - 1;
  const span = Math.max(1, to - from + 1);
  const percent = (day: number): number => Math.round(((day - from) / span) * 10000) / 100;
  const months: TimelineModel["months"] = [];
  for (let cursor = new Date(from * 86_400_000); cursor.getTime() / 86_400_000 <= to; cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))) {
    const startDay = cursor.getTime() / 86_400_000;
    const next = Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1) / 86_400_000;
    months.push({ label: monthName(cursor.getUTCMonth(), cursor.getUTCFullYear()), left: percent(startDay), width: percent(next) - percent(startDay) });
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
      width: Math.max(0.6, percent(dayNumber(row.end) + 1) - percent(dayNumber(row.start))),
    })),
    undated,
  };
};
