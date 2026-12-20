/**
 * Creating a parent issue with one sub-issue per TODO. Pure: the client is
 * passed in, so the order of requests, retries and partial failures are
 * tested with a fake client.
 */

import type { IssueItem } from "./github";
import { GitHubApiError, type CreatedIssue, type GitHubClient } from "./githubApi";

/** GitHub allows 100 sub-issues per parent; TodoForge stays well below. */
export const MAX_SUB_ISSUES = 50;

export interface IssueSpec {
  title: string;
  body: string;
  labels: readonly string[];
  assignees: readonly string[];
}

export interface ChildSpec extends IssueSpec {
  /** Ties the child to its TODO and to an earlier try. */
  key: string;
}

export interface IssuePlan {
  parent: IssueSpec;
  children: readonly ChildSpec[];
  /** Milestone number; sub-issues take the parent's. */
  milestone?: number;
}

/** Issues made so far, kept between tries so a retry does not make them twice. */
export interface PlanProgress {
  parent?: CreatedIssue;
  children: Map<string, CreatedIssue>;
}

export interface PlanResult extends PlanProgress {
  /** GitHub refused to link sub-issues; the children then only say "Part of #N". */
  linkRefused?: string;
  /** Children GitHub would not link one by one, by key. */
  unlinked: string[];
  /** Set when the run stopped; what was made before stays in `parent` and `children`. */
  error?: unknown;
}

export interface PlanHooks {
  /** Before each child, and once more at the end with `done === total`. */
  onStep?: (done: number, total: number) => void;
  /** After an issue is made: `key` is undefined for the parent. Used to add it to a project. */
  onCreated?: (issue: CreatedIssue, key: string | undefined) => Promise<void>;
}

export const partOf = (body: string, parent: number): string => `${body.trimEnd()}\n\nPart of #${parent}`;

/**
 * Creates the parent (unless an earlier try did), then each missing child in
 * order, and links each child as a sub-issue. A refused link does not stop
 * the run: the child keeps its "Part of #N" line. Any other error stops it.
 */
export const runPlan = async (
  client: GitHubClient,
  plan: IssuePlan,
  progress: PlanProgress,
  hooks: PlanHooks = {},
): Promise<PlanResult> => {
  const onStep = hooks.onStep ?? (() => undefined);
  const result: PlanResult = { parent: progress.parent, children: progress.children, unlinked: [] };
  try {
    if (!result.parent) {
      result.parent = await client.createIssue({ ...plan.parent, milestone: plan.milestone });
      progress.parent = result.parent;
      await hooks.onCreated?.(result.parent, undefined);
    }
    const parent = result.parent;
    const total = plan.children.length;
    for (const [index, child] of plan.children.entries()) {
      onStep(index, total);
      if (result.children.has(child.key)) {
        continue;
      }
      const created = await client.createIssue({
        title: child.title,
        body: partOf(child.body, parent.number),
        labels: child.labels,
        assignees: child.assignees,
        milestone: plan.milestone,
      });
      result.children.set(child.key, created);
      await hooks.onCreated?.(created, child.key);
      if (result.linkRefused !== undefined) {
        result.unlinked.push(child.key);
        continue;
      }
      try {
        await client.addSubIssue(parent.number, created.id);
      } catch (error) {
        // A sign-in problem or a lost connection stops the run like any other error.
        if (!(error instanceof GitHubApiError) || error.kind === "auth" || error.kind === "network" || error.kind === "rateLimit") {
          throw error;
        }
        result.linkRefused = error.message;
        result.unlinked.push(child.key);
      }
    }
    onStep(total, total);
  } catch (error) {
    result.error = error;
  }
  return result;
};

/** Names GitHub can assign, spelled as GitHub spells them; the rest are dropped. */
export const assignableOnly = (names: readonly string[], assignable: readonly string[]): string[] =>
  names.flatMap((name) => {
    const found = assignable.find((login) => login.toLowerCase() === name.toLowerCase());
    return found ? [found] : [];
  });

/** Labels every TODO shares, in the first TODO's spelling. */
export const sharedOf = (lists: readonly (readonly string[])[]): string[] => {
  const [first = [], ...rest] = lists;
  return first.filter((label) => rest.every((list) => list.some((other) => other.toLowerCase() === label.toLowerCase())));
};

const commonFolder = (paths: readonly string[]): string => {
  const split = paths.map((value) => value.split("/").slice(0, -1));
  const first = split[0] ?? [];
  let length = first.length;
  for (const parts of split.slice(1)) {
    let index = 0;
    while (index < length && parts[index] === first[index]) {
      index += 1;
    }
    length = index;
  }
  return first.slice(0, length).join("/");
};

/**
 * The parent's body: one line saying what it groups, then the files with
 * their TODO counts. GitHub lists the sub-issues itself, so they are not
 * repeated here.
 */
export const parentBody = (items: readonly IssueItem[]): string => {
  const files = new Map<string, number>();
  for (const item of items) {
    files.set(item.path, (files.get(item.path) ?? 0) + 1);
  }
  const folder = commonFolder([...files.keys()]);
  const lead = folder ? `${items.length} TODOs in \`${folder}\`, one sub-issue each.` : `${items.length} TODOs, one sub-issue each.`;
  return [lead, "", ...[...files.entries()].map(([file, count]) => `- \`${file}\`${count > 1 ? ` (${count})` : ""}`)].join("\n");
};

/** The latest of the TODOs' due dates, for a parent issue. */
export const latestDue = (dues: readonly (string | undefined)[]): string | undefined =>
  dues.filter((due): due is string => !!due).sort().at(-1);
