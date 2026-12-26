import assert from "node:assert/strict";
import { describe, it } from "mocha";

import { GitHubApiError, type CreatedIssue, type GitHubClient, type NewIssue } from "./githubApi";
import { assignableOnly, latestDue, parentBody, partOf, runPlan, sharedOf, type IssuePlan, type PlanProgress } from "./issuePlan";

interface Call {
  kind: "create" | "link";
  issue?: NewIssue;
  parent?: number;
  child?: number;
}

/** A client that numbers issues from 10 and can fail on one request, counted from 0. */
const fakeClient = (failAt?: { call: number; error: Error }): { client: GitHubClient; calls: Call[] } => {
  const calls: Call[] = [];
  let next = 10;
  let attempts = 0;
  const step = (): void => {
    attempts += 1;
    if (failAt && attempts - 1 === failAt.call) {
      throw failAt.error;
    }
  };
  const client: GitHubClient = {
    createIssue: async (issue) => {
      step();
      calls.push({ kind: "create", issue });
      const number = next++;
      return { id: number * 100, number, nodeId: `I_${number}`, url: `https://github.com/o/r/issues/${number}` };
    },
    addSubIssue: async (parent, child) => {
      step();
      calls.push({ kind: "link", parent, child });
    },
    listLabels: async () => [],
    listMilestones: async () => [],
    listAssignees: async () => [],
    findProject: () => Promise.reject(new Error("not used")),
    listProjects: async () => [],
    addToProject: async () => "item",
    setOption: async () => undefined,
    setDate: async () => undefined,
    issueStates: async () => new Map(),
    changedSince: async () => ({ notModified: true, issues: [] }),
    setIssueState: async () => undefined,
    setAssignees: async () => undefined,
    clearDate: async () => undefined,
    getIssue: () => Promise.reject(new Error("not used")),
    updateIssue: () => Promise.reject(new Error("not used")),
    addComment: async () => undefined,
    board: () => Promise.reject(new Error("not used")),
    timeline: async () => [],
    issueProjects: async () => ({ projects: [] }),
  };
  return { client, calls };
};

const plan: IssuePlan = {
  parent: { title: "Cache work", body: "2 TODOs", labels: ["perf"], assignees: [] },
  children: [
    { key: "1", title: "First", body: "TODO in `a.ts:1`", labels: ["perf", "bug"], assignees: ["onur"] },
    { key: "2", title: "Second", body: "TODO in `b.ts:2`", labels: [], assignees: [] },
  ],
  milestone: 3,
};

const fresh = (): PlanProgress => ({ children: new Map<string, CreatedIssue>() });

describe("issue plan", () => {
  it("creates the parent, then each child with the parent's milestone, and links it", async () => {
    const { client, calls } = fakeClient();
    const steps: string[] = [];
    const created: string[] = [];
    const result = await runPlan(client, plan, fresh(), {
      onStep: (done, total) => steps.push(`${done}/${total}`),
      onCreated: async (issue, key) => {
        created.push(`${key ?? "parent"}:#${issue.number}`);
      },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.parent?.number, 10);
    assert.deepEqual([...result.children.entries()].map(([key, issue]) => [key, issue.number]), [["1", 11], ["2", 12]]);
    assert.deepEqual(calls.map((call) => call.kind), ["create", "create", "link", "create", "link"]);
    assert.equal(calls[0]?.issue?.milestone, 3);
    assert.equal(calls[1]?.issue?.milestone, 3);
    assert.equal(calls[1]?.issue?.body, "TODO in `a.ts:1`\n\nPart of #10");
    assert.deepEqual(calls[1]?.issue?.labels, ["perf", "bug"]);
    assert.deepEqual(calls[2], { kind: "link", parent: 10, child: 1100 });
    assert.deepEqual(steps, ["0/2", "1/2", "2/2"]);
    assert.deepEqual(created, ["parent:#10", "1:#11", "2:#12"]);
  });

  it("keeps what was made when it stops, and a retry makes only the rest", async () => {
    const progress = fresh();
    const failing = fakeClient({ call: 3, error: new GitHubApiError("server", "Bad gateway", 502) });
    const first = await runPlan(failing.client, plan, progress);
    assert.ok(first.error instanceof GitHubApiError);
    assert.equal(first.parent?.number, 10);
    assert.deepEqual([...first.children.keys()], ["1"]);

    const { client, calls } = fakeClient();
    const second = await runPlan(client, plan, progress);
    assert.equal(second.error, undefined);
    assert.equal(second.parent?.number, 10);
    // Only the second child is made and linked to the parent from the first try.
    assert.deepEqual(calls.map((call) => call.kind), ["create", "link"]);
    assert.equal(calls[0]?.issue?.title, "Second");
    assert.equal(calls[1]?.parent, 10);
  });

  it("goes on with 'Part of #N' when GitHub refuses sub-issues", async () => {
    const { client, calls } = fakeClient({ call: 2, error: new GitHubApiError("notFound", "Not Found", 404) });
    const result = await runPlan(client, plan, fresh());
    assert.equal(result.error, undefined);
    assert.equal(result.linkRefused, "Not Found");
    assert.deepEqual(result.unlinked, ["1", "2"]);
    // After the first refusal it stops trying to link.
    assert.deepEqual(calls.map((call) => call.kind), ["create", "create", "create"]);
  });

  it("stops on a refused sign-in while linking", async () => {
    const { client } = fakeClient({ call: 2, error: new GitHubApiError("auth", "Bad credentials", 401) });
    const result = await runPlan(client, plan, fresh());
    assert.equal((result.error as GitHubApiError).kind, "auth");
    assert.deepEqual([...result.children.keys()], ["1"]);
  });

  it("keeps assignable names, shared labels and lists the files in the parent", () => {
    assert.deepEqual(assignableOnly(["Onur", "ghost"], ["onur", "ayse"]), ["onur"]);
    assert.deepEqual(sharedOf([["Perf", "bug"], ["perf"], ["PERF", "docs"]]), ["Perf"]);
    assert.deepEqual(sharedOf([]), []);
    const body = parentBody([
      { tag: "TODO", text: "a", path: "src/cache/a.ts", line: 1 },
      { tag: "TODO", text: "b", path: "src/cache/a.ts", line: 9 },
      { tag: "FIXME", text: "c", path: "src/cache/b.ts", line: 2 },
    ]);
    assert.equal(body, "3 TODOs in `src/cache`, one sub-issue each.\n\n- `src/cache/a.ts` (2)\n- `src/cache/b.ts`");
    assert.equal(partOf("Body\n", 7), "Body\n\nPart of #7");
    assert.equal(latestDue(["2026-12-01", undefined, "2027-01-05", "2026-12-24"]), "2027-01-05");
    assert.equal(latestDue([undefined]), undefined);
  });
});
