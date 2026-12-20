import assert from "node:assert/strict";
import { describe, it } from "mocha";

import { DEFAULT_STATUS_CONFIG, isClosedStatus, statusConfigFrom, writeStatus } from "../syntax/status";
import { issueKey, linkedIssueNumber, planSync, type SyncRecord } from "./issueSync";

const open = { closed: false };
const closed = { closed: true };
const kinds = (local: { closed: boolean }, remote: { closed: boolean }, record?: SyncRecord): string[] =>
  planSync(local, remote, record).steps.map((step) => step.kind);

describe("issue sync", () => {
  it("does nothing when both sides agree", () => {
    assert.deepEqual(kinds(open, open), []);
    assert.deepEqual(kinds(closed, closed, { local: open, remote: open }), []);
  });

  it("first sync: a closed issue marks the TODO done; a done TODO with an open issue only asks", () => {
    assert.deepEqual(kinds(open, closed), ["markDone"]);
    assert.deepEqual(kinds(closed, open), ["askClose"]);
  });

  it("closes or reopens the issue when only the TODO changed", () => {
    assert.deepEqual(kinds(closed, open, { local: open, remote: open }), ["closeIssue"]);
    assert.deepEqual(kinds(open, closed, { local: closed, remote: closed }), ["reopenIssue"]);
  });

  it("follows GitHub when the issue changed, and when both changed", () => {
    assert.deepEqual(kinds(open, closed, { local: open, remote: open }), ["markDone"]);
    assert.deepEqual(kinds(closed, open, { local: closed, remote: closed }), ["markOpen"]);
    // The TODO was reopened and the issue closed at the same time: GitHub wins.
    assert.deepEqual(kinds(open, closed, { local: closed, remote: open }), ["markDone"]);
  });

  it("records the final state of both sides", () => {
    assert.deepEqual(planSync(closed, open, { local: open, remote: open }).record, { local: closed, remote: closed });
    assert.deepEqual(planSync(closed, open, undefined).record, { local: closed, remote: open });
  });

  it("finds the linked issue number and builds a stable key", () => {
    assert.equal(linkedIssueNumber({ subTag: "#12", text: "Cache it" }), 12);
    assert.equal(linkedIssueNumber({ text: "Cache it, see #7" }), 7);
    assert.equal(linkedIssueNumber({ text: "Cache it (#8)" }), 8);
    assert.equal(linkedIssueNumber({ text: "Use C#9 later" }), undefined);
    assert.equal(linkedIssueNumber({ subTag: "JIRA-1", text: "nothing" }), undefined);
    assert.equal(issueKey("Octo/Repo", 3), "octo/repo#3");
  });

  it("reads the status names from the setting and writes the marker", () => {
    assert.deepEqual(statusConfigFrom(undefined, undefined), DEFAULT_STATUS_CONFIG);
    assert.deepEqual(statusConfigFrom("marker", { closeIssue: "~Shipped", uncloseIssue: "doing" }), { mode: "marker", close: "shipped", reopen: "doing" });
    assert.deepEqual(statusConfigFrom("other", { closeIssue: "two words" }), DEFAULT_STATUS_CONFIG);
    assert.ok(isClosedStatus({ tag: "TODO", meta: { status: "done", labels: [] } }, DEFAULT_STATUS_CONFIG));
    const marker = DEFAULT_STATUS_CONFIG;
    assert.equal(writeStatus("// TODO: #4 cache", 3, "TODO", "done", marker), "// TODO(~done): #4 cache");
    assert.equal(writeStatus("// TODO(onur, ~done): #4 cache", 3, "TODO", "todo", marker), "// TODO(~todo, onur): #4 cache");
    assert.equal(writeStatus("// TODO(~done): #4 cache", 3, "TODO", "done", marker), undefined);
    assert.equal(writeStatus("// FIXME: cache", 3, "TODO", "done", marker), undefined);
  });

  it("changes the tag itself in tag mode", () => {
    const tag = statusConfigFrom("tag", undefined);
    assert.equal(writeStatus("// TODO(~doing): #4 cache", 3, "TODO", "done", tag), "// DONE: #4 cache");
    assert.equal(writeStatus("// Done: #4 cache", 3, "Done", "todo", tag), "// Todo: #4 cache");
    // Other statuses still go into the metadata.
    assert.equal(writeStatus("// TODO: #4 cache", 3, "TODO", "doing", tag), "// TODO(~doing): #4 cache");
    assert.ok(isClosedStatus({ tag: "DONE", meta: undefined }, tag));
    assert.ok(!isClosedStatus({ tag: "DONE", meta: undefined }, DEFAULT_STATUS_CONFIG));
  });

  it("syncs the owner with the first assignee, sending only owners that look like logins", () => {
    const options = { ownerIsLogin: (owner: string) => /^[a-z]+$/i.test(owner), remoteDue: false };
    const steps = (local: object, remote: object, record?: SyncRecord): unknown[] =>
      planSync({ closed: false, ...local }, { closed: false, ...remote }, record, options).steps;
    // First sync: the assignee fills an empty owner.
    assert.deepEqual(steps({}, { owner: "onur" }), [{ kind: "setOwner", owner: "onur" }]);
    const base: SyncRecord = { local: { closed: false, owner: "onur" }, remote: { closed: false, owner: "onur" } };
    assert.deepEqual(steps({ owner: "ayse" }, { owner: "onur" }, base), [{ kind: "setAssignee", owner: "ayse" }]);
    assert.deepEqual(steps({ owner: "Onur K." }, { owner: "onur" }, base), []);
    assert.deepEqual(steps({ owner: "onur" }, { owner: "ayse" }, base), [{ kind: "setOwner", owner: "ayse" }]);
    assert.deepEqual(steps({ owner: "onur" }, {}, base), [{ kind: "setOwner", owner: undefined }]);
    assert.deepEqual(steps({ owner: "ONUR" }, { owner: "onur" }, base), []);
  });

  it("syncs the due date only when the project has a date field", () => {
    const steps = (remoteDue: boolean, local: object, remote: object, record?: SyncRecord): unknown[] =>
      planSync({ closed: false, ...local }, { closed: false, ...remote }, record, { ownerIsLogin: () => true, remoteDue }).steps;
    assert.deepEqual(steps(false, { due: "2026-12-31" }, {}), []);
    assert.deepEqual(steps(true, { due: "2026-12-31" }, {}), [{ kind: "setRemoteDue", due: "2026-12-31" }]);
    assert.deepEqual(steps(true, {}, { due: "2026-12-31" }), [{ kind: "setLocalDue", due: "2026-12-31" }]);
    const base: SyncRecord = { local: { closed: false, due: "2026-12-01" }, remote: { closed: false, due: "2026-12-01" } };
    assert.deepEqual(steps(true, { due: "2026-12-01" }, { due: "2027-01-10" }, base), [{ kind: "setLocalDue", due: "2027-01-10" }]);
    assert.deepEqual(steps(true, {}, { due: "2026-12-01" }, base), [{ kind: "setRemoteDue", due: undefined }]);
  });
});
