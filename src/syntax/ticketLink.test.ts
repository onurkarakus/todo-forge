import assert from "node:assert/strict";
import { describe, it } from "mocha";

import { insertIssueNumber } from "./ticketLink";

describe("insertIssueNumber", () => {
  const insert = (line: string, tag = "TODO", number = 12): string | undefined =>
    insertIssueNumber(line, line.indexOf(tag), tag, number);

  it("writes the number right after the tag", () => {
    assert.equal(insert("// TODO: cache the lookup"), "// TODO: #12 cache the lookup");
    assert.equal(insert("// TODO cache the lookup"), "// TODO #12 cache the lookup");
    assert.equal(insert("# FIXME - flaky", "FIXME"), "# FIXME - #12 flaky");
    assert.equal(insert("// TODO:fix"), "// TODO: #12 fix");
  });

  it("keeps inline metadata in front", () => {
    assert.equal(insert("// TODO(onur, 2026-12-01, !high): cache it"), "// TODO(onur, 2026-12-01, !high): #12 cache it");
    assert.equal(insert("// TODO(onur) cache it"), "// TODO(onur) #12 cache it");
  });

  it("keeps an @ sub-tag next to the tag", () => {
    assert.equal(insert("// FIXME@urgent: fix this", "FIXME"), "// FIXME@urgent: #12 fix this");
    assert.equal(insert("// TODO @ui-team: align"), "// TODO @ui-team: #12 align");
    assert.equal(insert("// TODO(onur) @urgent"), "// TODO(onur) @urgent #12");
  });

  it("handles a tag with no text and block comment ends", () => {
    assert.equal(insert("// TODO"), "// TODO #12");
    assert.equal(insert("// TODO: "), "// TODO: #12");
    assert.equal(insert("/* TODO */"), "/* TODO #12 */");
    assert.equal(insert("<!-- TODO: alt text -->"), "<!-- TODO: #12 alt text -->");
  });

  it("refuses a moved tag or an issue that is already there", () => {
    assert.equal(insertIssueNumber("// TODO: x", 0, "TODO", 12), undefined);
    assert.equal(insert("// TODOS: x"), undefined);
    assert.equal(insert("// TODO: #12 x"), undefined);
    assert.equal(insert("// TODO: see #123", "TODO", 12), "// TODO: #12 see #123");
  });
});
