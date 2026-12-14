import assert from "node:assert/strict";
import { describe, it } from "mocha";

import type { IssueDetail } from "./githubApi";
import { labelChip, labelTextColor, pageShell, renderBoardContent, renderIssueBody } from "./githubHtml";

const strings = new Proxy({}, { get: (_target, key) => String(key) }) as Record<string, string>;

const issue: IssueDetail = {
  id: 70,
  isPullRequest: false,
  number: 7,
  nodeId: "I_7",
  title: "<img src=x onerror=alert(1)> title",
  body: "raw <b>",
  bodyHtml: "<p>from GitHub</p>",
  state: "open",
  author: "onur",
  createdAt: "2026-12-14T10:00:00Z",
  updatedAt: "2026-12-14T10:00:00Z",
  comments: 0,
  labels: [{ name: "<bug>", color: "zzz" }],
  assignees: [],
  url: "https://github.com/o/r/issues/7",
};

describe("github html", () => {
  it("picks readable label text and never passes a bad color through", () => {
    assert.equal(labelTextColor("ffffff"), "#1f2328");
    assert.equal(labelTextColor("000000"), "#ffffff");
    const chip = labelChip({ name: "<b>", color: "red;}" });
    assert.match(chip, /data-bg="808080"/);
    assert.match(chip, /&lt;b&gt;/);
  });

  it("escapes titles, labels and the raw body in the issue view", () => {
    const html = renderIssueBody({ repository: "o/r", issue, timeline: [], todos: [] }, strings);
    assert.ok(!html.includes("<img src=x"));
    assert.ok(html.includes("&lt;img src=x"));
    assert.ok(html.includes("raw &lt;b&gt;"));
    assert.ok(html.includes("&lt;bug&gt;"));
    assert.ok(html.includes('data-action="setState" data-value="closed"'));
  });

  it("allows only nonce scripts and styles in the page", () => {
    const page = pageShell({ nonce: "abc", cspSource: "vscode-resource:", title: "<t>", body: "" });
    assert.match(page, /default-src 'none'/);
    assert.match(page, /script-src 'nonce-abc'/);
    assert.ok(page.includes("<title>&lt;t&gt;</title>"));
  });

  it("escapes item titles on the board", () => {
    const html = renderBoardContent(
      {
        title: "P",
        url: "",
        view: "board",
        filter: "",
        groupBy: "none",
        groupChoices: ["none"],
        groups: [{ name: "", empty: false, items: [{ id: "1", number: 1, title: "<script>x</script>", url: "", state: "open", isPullRequest: false, repository: "o/r", assignees: [], labels: [], fields: {} }] }],
        columns: [],
        total: 1,
        shown: 1,
        truncated: false,
      },
      strings,
    );
    assert.ok(!html.includes("<script>x"));
    assert.ok(html.includes('data-action="open" data-value="o/r#1"'));
  });
});
