import assert from "node:assert/strict";
import { describe, it } from "mocha";

import { codeContext, DRAFT_NOTE, fieldAt, formatDraft, parseDraft, splitList, type DraftFields } from "./issueDraft";

const base: DraftFields = {
  title: "Cache the parsed config",
  repository: "octo/repo",
  assignees: ["onur"],
  labels: ["TODO", "perf"],
  milestone: "",
  project: "octo/1",
  status: "Backlog",
  due: "2026-12-31",
  body: "In `src/a.ts` line 3.",
};

describe("issue draft", () => {
  it("writes the title first, then the field lines, the body and the note", () => {
    const text = formatDraft(base);
    const lines = text.split("\n");
    assert.equal(lines[0], "Cache the parsed config");
    assert.equal(lines[1], "");
    assert.equal(lines[2], "Repository: octo/repo");
    assert.ok(lines.includes("Labels: TODO, perf"));
    assert.ok(lines.includes("Milestone: "));
    assert.ok(text.includes(DRAFT_NOTE));
  });

  it("reads back what it wrote, without TodoForge's notes", () => {
    const parsed = parseDraft(formatDraft(base));
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.repo, { base: "https://github.com", owner: "octo", name: "repo" });
    assert.equal(parsed.fields.title, base.title);
    assert.deepEqual(parsed.fields.labels, ["TODO", "perf"]);
    assert.equal(parsed.fields.body, base.body);
  });

  it("keeps sub-issue ticks and titles, and needs at least one ticked", () => {
    const text = formatDraft({
      ...base,
      title: "",
      subIssues: [
        { key: 1, included: true, title: "First", location: "src/a.ts:3" },
        { key: 2, included: true, title: "Second", location: "src/b.ts:9" },
      ],
    })
      .replace("\n\nRepository", "Parent\n\nRepository")
      .replace("- [x] Second", "- [ ] Second");
    const parsed = parseDraft(text, true);
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.fields.subIssues?.map((item) => [item.key, item.included, item.title]), [
      [1, true, "First"],
      [2, false, "Second"],
    ]);
    const none = parseDraft(text.replace("- [x] First", "- [ ] First"), true);
    assert.ok(none.errors.some((error) => error.includes("Tick at least one")));
  });

  it("lists every problem to fix before creating", () => {
    const parsed = parseDraft(formatDraft({ ...base, title: "", repository: "nope", project: "", due: "2026-02-30" }));
    assert.equal(parsed.errors.length, 4);
  });

  it("finds the field under the cursor and splits lists", () => {
    assert.deepEqual(fieldAt("Labels: bug, "), { key: "labels", valueStart: 8 });
    assert.deepEqual(fieldAt("Projects: octo/1"), { key: "project", valueStart: 10 });
    assert.equal(fieldAt("Some text"), undefined);
    assert.deepEqual(splitList("@onur, ayse, Onur", true), ["onur", "ayse"]);
  });

  it("fences the code around the TODO", () => {
    const fenced = codeContext(["", "a()", "// TODO: x", "b()", ""], 2, "typescript", 2);
    assert.equal(fenced, "```typescript\na()\n// TODO: x\nb()\n```");
  });
});
