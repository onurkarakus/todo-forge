import assert from "node:assert/strict";
import { describe, it } from "mocha";

import {
  codeContext,
  DRAFT_NOTE,
  fieldAt,
  formatDraft,
  looksLikeLogin,
  milestoneNumber,
  parseDraft,
  splitList,
  type DraftFields,
} from "./issueDraft";

const base: DraftFields = {
  title: "Cache the parsed config",
  repository: "octo/repo",
  assignees: ["onur"],
  labels: ["TODO", "perf"],
  milestone: "",
  body: "TODO in `src/a.ts:3`",
};

describe("issue draft", () => {
  it("writes the title first, then the field lines, the description and the note", () => {
    const text = formatDraft(base);
    const lines = text.split("\n");
    assert.equal(lines[0], "Cache the parsed config");
    assert.equal(lines[1], "");
    assert.equal(lines[2], "Repository: octo/repo");
    assert.equal(lines[3], "Assignees: onur");
    assert.equal(lines[4], "Labels: TODO, perf");
    assert.equal(lines[5], "Milestone: ");
    assert.ok(text.includes(DRAFT_NOTE));
  });

  it("reads back what it wrote, without TodoForge's note", () => {
    const parsed = parseDraft(formatDraft({ ...base, milestone: "v1.7" }));
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.repo, { base: "https://github.com", owner: "octo", name: "repo" });
    assert.equal(parsed.fields.title, base.title);
    assert.deepEqual(parsed.fields.labels, ["TODO", "perf"]);
    assert.equal(parsed.fields.milestone, "v1.7");
    assert.equal(parsed.fields.body, base.body);
  });

  it("keeps the user's own HTML comments and Windows line endings in the description", () => {
    const text = formatDraft({ ...base, body: "Line one\n<!-- keep me -->\nLine two" }).replace(/\n/g, "\r\n");
    assert.equal(parseDraft(text).fields.body, "Line one\n<!-- keep me -->\nLine two");
  });

  it("reads field names in any case and removed field lines as empty", () => {
    const parsed = parseDraft("Title\n\nrepository: octo/repo\nLABELS: a, A, b\n\nBody");
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.fields.labels, ["a", "b"]);
    assert.deepEqual(parsed.fields.assignees, []);
    assert.equal(parsed.fields.milestone, "");
    assert.equal(parsed.fields.body, "Body");
  });

  it("lists every problem to fix before creating", () => {
    const parsed = parseDraft(formatDraft({ ...base, title: "", repository: "nope", assignees: ["not a user"] }));
    assert.equal(parsed.errors.length, 3);
    const long = parseDraft(formatDraft({ ...base, body: "x".repeat(60001) }));
    assert.ok(long.errors.some((error) => error.includes("too long")));
  });

  it("finds field lines and splits lists", () => {
    assert.deepEqual(fieldAt("Labels: bug, "), { key: "labels", valueStart: 8 });
    assert.deepEqual(fieldAt("milestone:"), { key: "milestone", valueStart: 10 });
    assert.equal(fieldAt("Some text"), undefined);
    assert.deepEqual(splitList("@onur, ayse, Onur", true), ["onur", "ayse"]);
    assert.ok(looksLikeLogin("octo-cat"));
    assert.ok(!looksLikeLogin("octo--cat"));
    assert.ok(!looksLikeLogin("-octo"));
  });

  it("fences the code around the TODO", () => {
    assert.equal(codeContext(["", "a()", "// TODO: x", "b()", ""], 2, "typescript", 2), "```typescript\na()\n// TODO: x\nb()\n```");
    assert.equal(codeContext(["x = `a`"], 0, "weird lang"), "```\nx = `a`\n```");
    assert.equal(codeContext(["", ""], 0, "ts"), "");
  });

  it("finds a milestone by title and prefers an open one", () => {
    const milestones = [
      { number: 1, title: "v1.7", open: false },
      { number: 4, title: "V1.7", open: true },
      { number: 2, title: "Later", open: false },
    ];
    assert.equal(milestoneNumber(milestones, "v1.7"), 4);
    assert.equal(milestoneNumber(milestones, " later "), 2);
    assert.equal(milestoneNumber(milestones, "v2"), undefined);
  });
});
