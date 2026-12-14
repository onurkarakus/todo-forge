import assert from "node:assert/strict";
import { describe, it } from "mocha";

import type { TodoMatch } from "../types";
import { filterByQuery, type QueryContext } from "../tree/query";
import { parseMetadata, parseStatus, rewriteMetadata, serializeMetadata } from "./metadata";
import { DEFAULT_STATUS_CONFIG, isClosedStatus, statusConfigFrom, statusOf, writeStatus } from "./status";

const match = (id: string, overrides: Partial<TodoMatch> = {}): TodoMatch => ({
  id,
  uri: "file:///w/src/a.ts",
  relativePath: "src/a.ts",
  line: Number(id),
  column: 3,
  endColumn: 20,
  leadColumn: 0,
  lineLength: 30,
  tag: "TODO",
  text: `item ${id}`,
  raw: `// TODO: item ${id}`,
  kind: "tag",
  ...overrides,
});

describe("status markers", () => {
  it("reads ~status inside the metadata, in any case, next to the other fields", () => {
    assert.equal(parseStatus("~Doing"), "doing");
    assert.equal(parseStatus("~"), undefined);
    assert.equal(parseStatus("done"), undefined);
    const parsed = parseMetadata("(onur, ~done, 2026-12-20, !high, #ui)");
    assert.equal(parsed.meta?.status, "done");
    assert.equal(parsed.meta?.owner, "onur");
    assert.equal(parsed.meta?.due, "2026-12-20");
    assert.deepEqual(parsed.meta?.labels, ["ui"]);
  });

  it("writes the status first and keeps the other fields", () => {
    assert.equal(serializeMetadata({ labels: ["ui"], owner: "onur", status: "doing" }).startsWith("(~doing, onur"), true);
    assert.equal(rewriteMetadata("// TODO(onur): fix", 3, "TODO", { status: "backlog" }), "// TODO(~backlog, onur): fix");
    assert.equal(rewriteMetadata("// TODO(~done, onur): fix", 3, "TODO", { status: null }), "// TODO(onur): fix");
  });

  it("reads the settings, with uncloseIssue as an older name for reopenIssue", () => {
    assert.deepEqual(statusConfigFrom(undefined, undefined), DEFAULT_STATUS_CONFIG);
    assert.deepEqual(statusConfigFrom("tag", { closeIssue: "DONE", uncloseIssue: "~Todo" }), { mode: "tag", close: "done", reopen: "todo" });
    assert.deepEqual(statusConfigFrom("odd", { closeIssue: "two words" }), DEFAULT_STATUS_CONFIG);
  });

  it("shows the status from the marker, or from the tag in tag mode", () => {
    const tagMode = statusConfigFrom("tag", {});
    assert.equal(statusOf(match("1", { meta: { labels: [], status: "doing" } }), DEFAULT_STATUS_CONFIG), "doing");
    assert.equal(statusOf(match("1", { tag: "DONE" }), DEFAULT_STATUS_CONFIG), undefined);
    assert.equal(statusOf(match("1", { tag: "DONE" }), tagMode), "done");
    assert.equal(isClosedStatus(match("1", { tag: "Done" }), tagMode), true);
    assert.equal(isClosedStatus(match("1", { meta: { labels: [], status: "done" } }), DEFAULT_STATUS_CONFIG), true);
  });

  it("writes a marker, or swaps the tag in tag mode keeping its case", () => {
    assert.equal(writeStatus("// TODO: fix", 3, "TODO", "done", DEFAULT_STATUS_CONFIG), "// TODO(~done): fix");
    assert.equal(writeStatus("// TODO(~done): fix", 3, "TODO", undefined, DEFAULT_STATUS_CONFIG), "// TODO: fix");
    assert.equal(writeStatus("// TODO(~done): fix", 3, "TODO", "done", DEFAULT_STATUS_CONFIG), undefined);
    const tagMode = statusConfigFrom("tag", {});
    assert.equal(writeStatus("// TODO(onur, ~doing): fix", 3, "TODO", "done", tagMode), "// DONE(onur): fix");
    assert.equal(writeStatus("// Done: fix", 3, "Done", "todo", tagMode), "// Todo: fix");
    assert.equal(writeStatus("// TODO: fix", 3, "TODO", "doing", tagMode), "// TODO(~doing): fix");
    assert.equal(writeStatus("// FIXME: fix", 3, "TODO", "done", tagMode), undefined, "never edits a tag that moved");
  });

  it("filters by status:… and the ~word shorthand", () => {
    const items = [
      match("1", { meta: { labels: [], status: "doing" } }),
      match("2", { meta: { labels: [], status: "done" } }),
      match("3"),
    ];
    const context: QueryContext = {
      today: "2026-12-14",
      staleAfterDays: 180,
      nowSeconds: Date.UTC(2026, 11, 14) / 1000,
      me: { names: [], emails: [] },
      blameOf: () => undefined,
      isNew: () => false,
    };
    const ids = (query: string, extra: Partial<QueryContext> = {}): string[] =>
      filterByQuery(items, query, { ...context, ...extra }).map((item) => item.id);
    assert.deepEqual(ids("status:doing"), ["1"]);
    assert.deepEqual(ids("~done"), ["2"]);
    assert.deepEqual(ids("-~done"), ["1", "3"]);
    assert.deepEqual(ids("status:doing,done"), ["1", "2"]);
    assert.deepEqual(ids("status:none"), ["3"]);
    assert.deepEqual(ids("~done", { statusOf: (item) => (item.id === "3" ? "done" : item.meta?.status) }), ["2", "3"]);
  });
});
