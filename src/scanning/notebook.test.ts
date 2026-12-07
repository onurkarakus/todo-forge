import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "mocha";

import { DEFAULT_SUBTAG_REGEX, DEFAULT_TAGS } from "../config/defaults";
import { cellSyntaxPath, isNotebookPath, parseNotebook, scanNotebookCells, type NotebookCellSource } from "./notebook";
import { compileParseOptions, type ParseOptions } from "./parseLine";

const options: ParseOptions = {
  tags: DEFAULT_TAGS,
  caseSensitive: false,
  customRegex: "",
  subTagRegex: DEFAULT_SUBTAG_REGEX,
  markdownEnabled: true,
  multiline: false,
  multilineMaxLines: 3,
};
const location = { uri: "file:///w/nb.ipynb", relativePath: "nb.ipynb", workspaceFolder: "/w" };
const scan = (cells: readonly NotebookCellSource[], parse: ParseOptions = options): ReturnType<typeof scanNotebookCells> =>
  scanNotebookCells(cells, location, compileParseOptions(parse).matcher, parse);

const fixture = path.join(__dirname, "..", "..", "test", "fixtures", "sample", "notebooks", "analysis.ipynb");

describe("notebooks", () => {
  it("recognises .ipynb paths", () => {
    assert.equal(isNotebookPath("a/b/Report.IPYNB"), true);
    assert.equal(isNotebookPath("a/ipynb.py"), false);
  });

  it("reads cells from array and string sources and picks each cell's language", () => {
    const cells = parseNotebook(fs.readFileSync(fixture, "utf8"));
    assert.deepEqual(
      cells?.map((cell) => [cell.kind, cell.language]),
      [
        ["markdown", "python"],
        ["code", "python"],
        ["raw", "python"],
        ["code", "sql"],
      ],
    );
    assert.equal(cells?.[3]?.text, "-- HACK: temp table\nSELECT 1");
  });

  it("returns undefined for JSON that is not a notebook", () => {
    assert.equal(parseNotebook("{not json"), undefined);
    assert.equal(parseNotebook('{"cells": 3}'), undefined);
    assert.deepEqual(parseNotebook('{"cells": []}'), []);
  });

  it("maps languages to comment syntax", () => {
    assert.equal(cellSyntaxPath({ kind: "code", language: "python", text: "" }), "cell.py");
    assert.equal(cellSyntaxPath({ kind: "code", language: "R", text: "" }), "cell.r");
    assert.equal(cellSyntaxPath({ kind: "code", language: "csharp", text: "" }), "cell.cs");
    assert.equal(cellSyntaxPath({ kind: "markdown", language: "python", text: "" }), "cell.md");
  });

  it("finds TODOs in code and markdown cells only, with cell-relative lines", () => {
    const cells = parseNotebook(fs.readFileSync(fixture, "utf8")) ?? [];
    const found = scan(cells).map((match) => [match.cell, match.line, match.tag, match.text]);
    assert.deepEqual(found, [
      [0, 1, "TODO", "explain the seasonal dip"],
      [0, 2, "MARKDOWN", "check the outliers"],
      [1, 2, "TODO", "load from parquet instead of csv"],
      [1, 3, "FIXME", "hard-coded path"],
      [3, 0, "HACK", "temp table"],
    ]);
  });

  it("keeps metadata, unique ids and the notebook location", () => {
    const matches = scan([
      { kind: "code", language: "python", text: "# TODO(onur, !high): a" },
      { kind: "code", language: "python", text: "# TODO(onur, !high): a" },
    ]);
    assert.equal(matches.length, 2);
    assert.notEqual(matches[0]?.id, matches[1]?.id);
    assert.equal(matches[0]?.meta?.owner, "onur");
    assert.equal(matches[0]?.meta?.priority, "high");
    assert.equal(matches[1]?.uri, location.uri);
    assert.equal(matches[1]?.relativePath, "nb.ipynb");
  });

  it("uses the cell's comment syntax", () => {
    const matches = scan([
      { kind: "code", language: "javascript", text: "// TODO: js\n# TODO: not a js comment" },
      { kind: "code", language: "r", text: "# TODO: r" },
    ]);
    assert.deepEqual(matches.map((match) => match.text), ["js", "r"]);
  });

  it("joins multiline TODOs inside a cell", () => {
    const matches = scan([{ kind: "code", language: "python", text: "# TODO: first\n#   second\nx = 1" }], {
      ...options,
      multiline: true,
    });
    assert.equal(matches[0]?.text, "first second");
  });
});
