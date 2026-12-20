import type { TodoMatch } from "../types";
import { rewriteMetadata } from "./metadata";

/**
 * The work status that issue sync reads and writes: the `~status` marker in
 * the metadata (`TODO(~done): …`). `todoforge.github.statusTag` says which
 * status means a closed issue and which one is written when it opens again.
 */

export interface StatusConfig {
  /** Status that means "closed", lower case. */
  close: string;
  /** Status written when an issue opens again, lower case. */
  reopen: string;
}

export const DEFAULT_STATUS_CONFIG: StatusConfig = { close: "done", reopen: "todo" };

const clean = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const word = value.trim().replace(/^~/, "").toLowerCase();
  return /^[a-z][\w-]{0,30}$/.test(word) ? word : undefined;
};

/** Reads `todoforge.github.statusTag`; `uncloseIssue` is accepted for `reopenIssue`. */
export const statusConfigFrom = (tags: unknown): StatusConfig => {
  const record = tags && typeof tags === "object" ? (tags as Record<string, unknown>) : {};
  return {
    close: clean(record.closeIssue) ?? DEFAULT_STATUS_CONFIG.close,
    reopen: clean(record.reopenIssue) ?? clean(record.uncloseIssue) ?? DEFAULT_STATUS_CONFIG.reopen,
  };
};

/** The status a TODO shows, lower case, or undefined. */
export const statusOf = (match: Pick<TodoMatch, "meta">): string | undefined => match.meta?.status;

export const isClosedStatus = (match: Pick<TodoMatch, "meta">, config: StatusConfig): boolean => statusOf(match) === config.close;

/**
 * The line with the new status written, or undefined when the tag is no
 * longer at `column` or nothing changes. `status` undefined removes it.
 */
export const writeStatus = (line: string, column: number, tag: string, status: string | undefined): string | undefined => {
  if (line.slice(column, column + tag.length).toLowerCase() !== tag.toLowerCase()) {
    return undefined;
  }
  const next = rewriteMetadata(line, column, tag, { status: status ?? null });
  return next === undefined || next === line ? undefined : next;
};
