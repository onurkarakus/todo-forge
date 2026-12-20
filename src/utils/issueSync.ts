/**
 * Pure decisions for issue sync. A linked TODO and its issue are compared
 * with what both sides looked like after the last sync, so TodoForge can tell
 * which side changed. Three small fields are synced: open/closed, the owner
 * (first assignee) and the due date. A TODO is never deleted here.
 */

export interface SyncSide {
  closed: boolean;
  /** TODO owner, or the issue's first assignee. */
  owner?: string;
  due?: string;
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
  | { kind: "askClose" }
  | { kind: "setAssignee"; owner: string | undefined }
  | { kind: "setOwner"; owner: string | undefined }
  | { kind: "setRemoteDue"; due: string | undefined }
  | { kind: "setLocalDue"; due: string | undefined };

export interface SyncPlan {
  steps: SyncStep[];
  /** What to store once every step succeeded. */
  record: SyncRecord;
}

export interface SyncOptions {
  /** The owner can be sent as an assignee (it looks like a GitHub login). */
  ownerIsLogin: (owner: string) => boolean;
  /** The issue is in a project with a due date field. */
  remoteDue: boolean;
}

const sameText = (a: string | undefined, b: string | undefined): boolean => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

const NO_OPTIONS: SyncOptions = { ownerIsLogin: () => false, remoteDue: false };

export const planSync = (local: SyncSide, remote: SyncSide, record: SyncRecord | undefined, options: SyncOptions = NO_OPTIONS): SyncPlan => {
  const steps: SyncStep[] = [];
  const finalLocal: SyncSide = { ...local };
  const finalRemote: SyncSide = { ...remote };

  // Open / closed.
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

  // Owner ↔ first assignee. On the first sync an assignee fills an empty owner.
  if (!sameText(local.owner, remote.owner)) {
    const localChanged = record ? !sameText(record.local.owner, local.owner) : false;
    const remoteChanged = record ? !sameText(record.remote.owner, remote.owner) : !local.owner;
    if (localChanged && !remoteChanged) {
      // An owner like "Onur K." is not a login; it stays in the comment only.
      if (!local.owner || options.ownerIsLogin(local.owner)) {
        steps.push({ kind: "setAssignee", owner: local.owner });
        finalRemote.owner = local.owner;
      }
    } else if (remoteChanged) {
      steps.push({ kind: "setOwner", owner: remote.owner });
      finalLocal.owner = remote.owner;
    }
  }

  // Due date, only when the issue's project has a date field for it.
  if (options.remoteDue && (local.due ?? "") !== (remote.due ?? "")) {
    const localChanged = record ? (record.local.due ?? "") !== (local.due ?? "") : !remote.due;
    const remoteChanged = record ? (record.remote.due ?? "") !== (remote.due ?? "") : Boolean(remote.due) && !local.due;
    if (localChanged && !remoteChanged) {
      steps.push({ kind: "setRemoteDue", due: local.due });
      finalRemote.due = local.due;
    } else if (remoteChanged) {
      steps.push({ kind: "setLocalDue", due: remote.due });
      finalLocal.due = remote.due;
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
