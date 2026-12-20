/**
 * Pure decisions for issue sync. A linked TODO and its issue are compared
 * with what both sides looked like after the last sync, so TodoForge can tell
 * which side changed. A TODO is never deleted here.
 */

export interface SyncSide {
  closed: boolean;
}

/** Both sides as they were after the last sync. */
export interface SyncRecord {
  local: SyncSide;
  remote: SyncSide;
}

export type SyncStep =
  | { kind: "closeIssue" }
  | { kind: "reopenIssue" }
  | { kind: "markDone" }
  | { kind: "markOpen" }
  /** A TODO marked done whose issue is open, seen for the first time: ask before closing. */
  | { kind: "askClose" };

export interface SyncPlan {
  steps: SyncStep[];
  /** What to store once every step succeeded. */
  record: SyncRecord;
}

export const planSync = (local: SyncSide, remote: SyncSide, record: SyncRecord | undefined): SyncPlan => {
  const steps: SyncStep[] = [];
  const finalLocal: SyncSide = { ...local };
  const finalRemote: SyncSide = { ...remote };
  if (local.closed !== remote.closed) {
    if (!record) {
      // First time this pair is seen: a closed issue wins, a done TODO only asks.
      if (remote.closed) {
        steps.push({ kind: "markDone" });
        finalLocal.closed = true;
      } else {
        steps.push({ kind: "askClose" });
      }
    } else {
      const localChanged = record.local.closed !== local.closed;
      const remoteChanged = record.remote.closed !== remote.closed;
      if (localChanged && !remoteChanged) {
        steps.push({ kind: local.closed ? "closeIssue" : "reopenIssue" });
        finalRemote.closed = local.closed;
      } else if (remoteChanged) {
        // Remote changed, or both changed in different ways: GitHub is the shared record, so it wins.
        steps.push({ kind: remote.closed ? "markDone" : "markOpen" });
        finalLocal.closed = remote.closed;
      }
    }
  }
  return { steps, record: { local: finalLocal, remote: finalRemote } };
};

/** `owner/repo#12` for GitHub.com, `host/owner/repo#12` for Enterprise. */
export const issueKey = (repository: string, number: number): string => `${repository.toLowerCase()}#${number}`;

/**
 * The issue a TODO points at: the `#12` sub-tag TodoForge writes, or the first
 * `#12` in its text. Undefined when there is none.
 */
export const linkedIssueNumber = (match: { subTag?: string; text: string }): number | undefined => {
  const sub = /^#(\d+)$/.exec(match.subTag ?? "");
  const found = sub ?? /(?:^|[\s(])#(\d+)\b/.exec(match.text);
  const value = Number(found?.[1]);
  return Number.isInteger(value) && value > 0 ? value : undefined;
};
