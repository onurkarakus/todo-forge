import assert from "node:assert/strict";
import { describe, it } from "mocha";

import {
  codeContext,
  DRAFT_NOTE,
  fieldAt,
  formatDraft,
  isFieldMenu,
  looksLikeLogin,
  milestoneNumber,
  parseDraft,
  splitList,
  valueRange,
  valuesOn,
  type DraftFields,
} from "./issueDraft";

const base: DraftFields = {
  title: "Cache the parsed config",
  repository: "octo/repo",
  assignees: ["onur"],
  labels: ["TODO", "perf"],
  milestone: "",
  project: "",
  status: "",
  due: "",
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
    assert.equal(lines[6], "Projects: ");
    assert.equal(lines[7], "Status: ");
    assert.equal(lines[8], "Due: ");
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

  it("replaces the whole value of a single field and the item under the cursor in a list", () => {
    const milestone = "Milestone: v1";
    assert.deepEqual(valueRange(milestone, 12, false, 11), { start: 11, end: 13 });
    const labels = "Labels: bug,  @perf , docs";
    // Cursor inside "perf": the item between the commas, without "@" and spaces.
    assert.deepEqual(valueRange(labels, 16, true, 8), { start: 15, end: 19 });
    // Cursor after the last comma.
    assert.deepEqual(valueRange("Labels: bug, ", 13, true, 8), { start: 13, end: 13 });
    // Cursor at the start of the value.
    assert.deepEqual(valueRange("Labels: bug", 8, true, 8), { start: 8, end: 11 });
  });

  it("reads the values on a field line and spots the field menu", () => {
    assert.deepEqual(valuesOn("Assignees: @Onur, ayse"), ["onur", "ayse"]);
    assert.deepEqual(valuesOn("Text"), []);
    assert.ok(isFieldMenu("  /"));
    assert.ok(!isFieldMenu("a /"));
  });

  it("keeps sub-issue ticks and edited titles, and needs at least one ticked", () => {
    const text = formatDraft({
      ...base,
      title: "Cache work",
      subIssues: [
        { key: 1, included: true, title: "First", location: "src/a.ts:3" },
        { key: 2, included: true, title: "Second", location: "src/b.ts:9" },
      ],
    })
      .replace("- [x] Second", "- [ ] Second")
      .replace("] First", "] First, renamed");
    const parsed = parseDraft(text, true);
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.fields.body, base.body);
    assert.deepEqual(
      parsed.fields.subIssues?.map((item) => [item.key, item.included, item.title, item.location]),
      [
        [1, true, "First, renamed", "src/a.ts:3"],
        [2, false, "Second", "src/b.ts:9"],
      ],
    );
    const none = parseDraft(text.replace("- [x] First", "- [ ] First"), true);
    assert.ok(none.errors.some((error) => error.includes("Tick at least one")));
    // A single-TODO draft leaves a "## Sub-issues" heading in the description.
    assert.ok(parseDraft(text).fields.body.includes("## Sub-issues"));
  });

  it("reads the project lines and checks them", () => {
    const parsed = parseDraft(formatDraft({ ...base, project: "octo/1", status: "In progress", due: "2026-12-31" }));
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.fields.project, "octo/1");
    assert.equal(parsed.fields.status, "In progress");
    assert.equal(parsed.fields.due, "2026-12-31");
    assert.equal(parseDraft("T\n\nRepository: octo/repo\nProject: octo/2\n\nBody").fields.project, "octo/2");
    const wrong = parseDraft(formatDraft({ ...base, project: "octo", status: "Backlog", due: "2026-02-30" }));
    assert.equal(wrong.errors.length, 2);
    const statusOnly = parseDraft(formatDraft({ ...base, status: "Backlog" }));
    assert.ok(statusOnly.errors.some((error) => error.includes("Set Projects too")));
    assert.deepEqual(fieldAt("Projects: o"), { key: "project", valueStart: 10 });
  });
});
