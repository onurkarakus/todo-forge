import assert from "node:assert/strict";
import { describe, it } from "mocha";

import { issueKey, linkedIssueNumber, planSync, type SyncRecord, type SyncSide } from "./issueSync";

const options = { ownerIsLogin: (owner: string) => /^[a-z\d-]+$/i.test(owner), remoteDue: true };
const kinds = (local: SyncSide, remote: SyncSide, record?: SyncRecord): string[] =>
  planSync(local, remote, record, options).steps.map((step) => step.kind);

describe("issue sync plan", () => {
  it("does nothing when both sides agree", () => {
    const side = { closed: false, owner: "onur", due: "2026-12-20" };
    assert.deepEqual(kinds(side, side, { local: side, remote: side }), []);
  });

  it("first sync: a closed issue marks the TODO done; a done TODO with an open issue only asks", () => {
    assert.deepEqual(kinds({ closed: false }, { closed: true }), ["markDone"]);
    assert.deepEqual(kinds({ closed: true }, { closed: false }), ["askClose"]);
  });

  it("closes or reopens the issue when only the TODO changed", () => {
    const open = { closed: false };
    assert.deepEqual(kinds({ closed: true }, open, { local: open, remote: open }), ["closeIssue"]);
    const closed = { closed: true };
    assert.deepEqual(kinds({ closed: false }, closed, { local: closed, remote: closed }), ["reopenIssue"]);
  });

  it("follows GitHub when the issue changed, and when both changed", () => {
    const open = { closed: false };
    assert.deepEqual(kinds(open, { closed: true }, { local: open, remote: open }), ["markDone"]);
    const closed = { closed: true };
    assert.deepEqual(kinds(closed, { closed: false }, { local: closed, remote: closed }), ["markOpen"]);
  });

  it("syncs the owner with the first assignee, sending only owners that look like logins", () => {
    const before = { closed: false, owner: "onur" };
    assert.deepEqual(kinds({ closed: false, owner: "ayse" }, before, { local: before, remote: before }), ["setAssignee"]);
    assert.deepEqual(kinds({ closed: false, owner: "Ayşe Y" }, before, { local: before, remote: before }), []);
    assert.deepEqual(kinds(before, { closed: false, owner: "ayse" }, { local: before, remote: before }), ["setOwner"]);
    assert.deepEqual(kinds({ closed: false }, { closed: false, owner: "ayse" }), ["setOwner"], "fills an empty owner on first sight");
    assert.deepEqual(kinds({ closed: false, owner: "onur" }, { closed: false, owner: "ayse" }), [], "keeps the TODO owner on first sight");
  });

  it("syncs the due date only when the project has a date field", () => {
    const before = { closed: false, due: "2026-12-20" };
    assert.deepEqual(kinds({ closed: false, due: "2026-12-24" }, before, { local: before, remote: before }), ["setRemoteDue"]);
    assert.deepEqual(kinds(before, { closed: false, due: "2026-12-24" }, { local: before, remote: before }), ["setLocalDue"]);
    assert.deepEqual(
      planSync({ closed: false, due: "2026-12-24" }, before, { local: before, remote: before }, { ...options, remoteDue: false }).steps,
      [],
    );
  });

  it("records the final state of both sides", () => {
    const open = { closed: false };
    const plan = planSync({ closed: true }, open, { local: open, remote: open }, options);
    assert.deepEqual(plan.record, { local: { closed: true }, remote: { closed: true } });
  });

  it("finds the linked issue number and builds a stable key", () => {
    assert.equal(linkedIssueNumber({ subTag: "#12", text: "fix it" }), 12);
    assert.equal(linkedIssueNumber({ text: "fix it, see #7" }), 7);
    assert.equal(linkedIssueNumber({ text: "fix color#fff" }), undefined);
    assert.equal(linkedIssueNumber({ subTag: "JIRA-1", text: "nothing" }), undefined);
    assert.equal(issueKey("Octo/Repo", 3), "octo/repo#3");
  });
});
