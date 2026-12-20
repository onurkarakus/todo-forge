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
    assert.deepEqual(statusConfigFrom(undefined), DEFAULT_STATUS_CONFIG);
    assert.deepEqual(statusConfigFrom({ closeIssue: "~Shipped", uncloseIssue: "doing" }), { close: "shipped", reopen: "doing" });
    assert.deepEqual(statusConfigFrom({ closeIssue: "two words" }), DEFAULT_STATUS_CONFIG);
    assert.ok(isClosedStatus({ meta: { status: "done", labels: [] } }, DEFAULT_STATUS_CONFIG));
    assert.equal(writeStatus("// TODO: #4 cache", 3, "TODO", "done"), "// TODO(~done): #4 cache");
    assert.equal(writeStatus("// TODO(onur, ~done): #4 cache", 3, "TODO", "todo"), "// TODO(~todo, onur): #4 cache");
    assert.equal(writeStatus("// TODO(~done): #4 cache", 3, "TODO", "done"), undefined);
    assert.equal(writeStatus("// FIXME: cache", 3, "TODO", "done"), undefined);
  });
});
