import assert from "node:assert/strict";
import { describe, it } from "mocha";

import { groupBoard } from "./board";
import { renderBoardContent, renderBoardPage, type BoardViewData } from "./boardHtml";
import type { BoardField, BoardItem } from "./githubApi";

const s = new Proxy({}, { get: (_target, key) => (key === "showing" ? "{0} of {1}" : key === "noValue" ? "No {0}" : `[${String(key)}]`) }) as Record<string, string>;

const fields: BoardField[] = [{ name: "Status", type: "singleSelect", options: ["Todo", "Done"] }];

const items: BoardItem[] = [
  {
    id: "1",
    number: 7,
    title: "Fix <b>it</b>",
    url: "https://github.com/o/r/issues/7",
    state: "open",
    isPullRequest: false,
    repository: "o/r",
    assignees: ["ayse"],
    labels: [{ name: "bug", color: "d73a4a" }],
    fields: { Status: "Todo", Points: "<3>" },
  },
  { id: "2", number: 8, title: "PR", url: "https://github.com/o/r/pull/8", state: "merged", isPullRequest: true, repository: "o/r", assignees: [], labels: [], fields: { Status: "Done" } },
  { id: "3", title: "Idea", url: "", state: "draft", isPullRequest: false, repository: "", assignees: [], labels: [], fields: {} },
];

const data = (patch: Partial<BoardViewData> = {}): BoardViewData => ({
  title: "Roadmap",
  url: "https://github.com/orgs/o/projects/1",
  view: "board",
  filter: "",
  groupBy: "Status",
  groups: groupBoard(items, "Status", fields),
  columns: ["Status", "Points"],
  total: 3,
  shown: 3,
  truncated: false,
  ...patch,
});

describe("project board html", () => {
  it("draws a column per status with counts, and the items without one last", () => {
    const html = renderBoardContent(data(), s);
    assert.ok(html.includes("<p class=\"muted\">3 of 3</p>"));
    assert.ok(/<span>Todo<\/span><span class="count">1<\/span>/.test(html));
    assert.ok(/<span>Done<\/span><span class="count">1<\/span>/.test(html));
    assert.ok(/<span>No Status<\/span><span class="count">1<\/span>/.test(html));
    assert.ok(html.indexOf("Todo") < html.indexOf("Done") && html.indexOf("Done") < html.indexOf("No Status"));
  });

  it("opens issues in the issue view, pull requests on GitHub, and drafts nowhere", () => {
    const html = renderBoardContent(data(), s);
    assert.ok(html.includes('data-action="open" data-value="o/r#7" tabindex="0"'));
    assert.ok(html.includes('data-action="openUrl" data-value="https://github.com/o/r/pull/8" tabindex="0"'));
    assert.ok(/<div class="card" ><div><span class="badge draft">/.test(html));
  });

  it("escapes titles and field values", () => {
    const table = renderBoardContent(data({ view: "table" }), s);
    assert.ok(table.includes("Fix &lt;b&gt;it&lt;/b&gt;"));
    assert.ok(table.includes("<td>&lt;3&gt;</td>"));
    assert.ok(!table.includes("<b>it</b>"));
    assert.ok(renderBoardPage(data({ title: "<x>", filter: '"><script>' }), s).includes('value="&quot;&gt;&lt;script&gt;"'));
  });

  it("draws a table with group rows and the project's fields as columns", () => {
    const html = renderBoardContent(data({ view: "table" }), s);
    assert.ok(html.includes("<th>[title]</th><th>[assignees]</th><th>Status</th><th>Points</th><th>[labels]</th>"));
    assert.ok(html.includes('<tr class="group"><th colspan="5">Todo <span class="count">1</span></th></tr>'));
    const flat = renderBoardContent(data({ view: "table", groupBy: undefined, groups: groupBoard(items, undefined, fields) }), s);
    assert.ok(!flat.includes('class="group"'));
  });

  it("says when nothing matches, when items were left out, and when loading failed", () => {
    assert.ok(renderBoardContent(data({ shown: 0, groups: [] }), s).includes("[nothingMatches]"));
    assert.ok(renderBoardContent(data({ truncated: true }), s).includes("[truncated]"));
    assert.ok(renderBoardContent(data({ error: "No <access>" }), s).includes('<div class="banner error" role="alert">No &lt;access&gt;</div>'));
  });

  it("marks the current tab and keeps the filter in its box", () => {
    const page = renderBoardPage(data({ view: "table", filter: "status:Done" }), s);
    assert.ok(page.includes('data-value="table" aria-selected="true"'));
    assert.ok(page.includes('data-value="board" aria-selected="false"'));
    assert.ok(page.includes('id="filter" type="search" value="status:Done"'));
    assert.ok(page.includes('<div id="root">'));
  });
});
