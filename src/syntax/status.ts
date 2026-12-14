import type { TodoMatch } from "../types";
import { rewriteMetadata } from "./metadata";

/**
 * Work status of a TODO. In `marker` mode it is the `~status` token in the
 * metadata (`TODO(~doing): …`). In `tag` mode the tag itself carries it, so a
 * closed issue turns `TODO` into `DONE`.
 */
export type StatusMode = "marker" | "tag";

export const KNOWN_STATUSES = ["todo", "backlog", "doing", "done"] as const;

export interface StatusConfig {
  mode: StatusMode;
  /** Status (or tag, in `tag` mode) that means "closed", lower case. */
  close: string;
  /** Status (or tag) written when an issue opens again, lower case. */
  reopen: string;
}

export const DEFAULT_STATUS_CONFIG: StatusConfig = { mode: "marker", close: "done", reopen: "todo" };

const clean = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const word = value.trim().replace(/^~/, "").toLowerCase();
  return /^[a-z][\w-]{0,30}$/.test(word) ? word : undefined;
};

/** Reads `todoforge.github.statusMode` and `todoforge.github.statusTag`; `uncloseIssue` is accepted for `reopenIssue`. */
export const statusConfigFrom = (mode: unknown, tags: unknown): StatusConfig => {
  const record = tags && typeof tags === "object" ? (tags as Record<string, unknown>) : {};
  return {
    mode: mode === "tag" ? "tag" : "marker",
    close: clean(record.closeIssue) ?? DEFAULT_STATUS_CONFIG.close,
    reopen: clean(record.reopenIssue) ?? clean(record.uncloseIssue) ?? DEFAULT_STATUS_CONFIG.reopen,
  };
};

/** The status a TODO shows, lower case, or undefined. */
export const statusOf = (match: Pick<TodoMatch, "tag" | "meta">, config: StatusConfig): string | undefined => {
  if (config.mode === "tag") {
    const tag = match.tag.toLowerCase();
    if (tag === config.close) {
      return config.close;
    }
  }
  return match.meta?.status;
};

export const isClosedStatus = (match: Pick<TodoMatch, "tag" | "meta">, config: StatusConfig): boolean =>
  statusOf(match, config) === config.close;

const caseLike = (sample: string, word: string): string => {
  if (sample === sample.toUpperCase()) {
    return word.toUpperCase();
  }
  if (sample === sample.toLowerCase()) {
    return word.toLowerCase();
  }
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
};

/**
 * Returns the line with the new status written, or undefined when the tag is
 * no longer at `column` or nothing changes. `status` undefined removes it.
 * In `tag` mode only the close and reopen values change the tag; any other
 * status goes into the metadata as a marker.
 */
export const writeStatus = (
  line: string,
  column: number,
  tag: string,
  status: string | undefined,
  config: StatusConfig,
): string | undefined => {
  const written = line.slice(column, column + tag.length);
  if (written.toLowerCase() !== tag.toLowerCase()) {
    return undefined;
  }
  if (config.mode === "tag" && status && (status === config.close || status === config.reopen)) {
    const next = caseLike(written, status);
    if (next === written) {
      return undefined;
    }
    const swapped = `${line.slice(0, column)}${next}${line.slice(column + tag.length)}`;
    // A leftover `~status` marker would contradict the tag, so drop it.
    const cleared = rewriteMetadata(swapped, column, next, { status: null });
    return cleared ?? swapped;
  }
  const next = rewriteMetadata(line, column, tag, { status: status ?? null });
  return next === line ? undefined : next;
};
