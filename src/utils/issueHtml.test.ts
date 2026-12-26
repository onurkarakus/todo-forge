import assert from "node:assert/strict";
import { describe, it } from "mocha";

import type { IssueDetail } from "./githubApi";
import { escapeHtml, labelChip, labelTextColor, pageShell, renderIssueBody, renderMessage, sanitizeHtml, type IssueViewData } from "./issueHtml";

const s = new Proxy({}, { get: (_target, key) => `[${String(key)}]` }) as Record<string, string>;

const issue: IssueDetail = {
  number: 42,
  nodeId: "I_42",
  title: "Cache <the> \"config\"",
  body: "Body",
  bodyHtml: "<p>Body</p>",
  state: "open",
  url: "https://github.com/octo/repo/issues/42",
  author: "onur",
  createdAt: "2026-12-20T10:00:00Z",
  labels: [{ name: "perf<script>", color: "ededed" }],
  assignees: ["ayse"],
  milestone: "v1.7",
  comments: 1,
  isPullRequest: false,
};

const data = (patch: Partial<IssueViewData> = {}): IssueViewData => ({ issue, timeline: [], projects: { projects: [] }, todos: [], ...patch });

describe("issue view html", () => {
  it("escapes every text from GitHub", () => {
    const html = renderIssueBody(
      data({
        timeline: [{ kind: "assigned", actor: "<img src=x onerror=alert(1)>", createdAt: "\"><script>", assignee: "a&b" }],
        todos: [{ id: "x\" onclick=\"y", label: "TODO: <b>", where: "a.ts:1" }],
      }),
      s,
    );
    assert.ok(html.includes("Cache &lt;the&gt; &quot;config&quot;"));
    assert.ok(html.includes("perf&lt;script&gt;"));
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
    assert.ok(html.includes("a&amp;b"));
    assert.ok(html.includes('data-value="x&quot; onclick=&quot;y"'));
    assert.ok(!html.includes("<script"));
    assert.ok(!/<img src=x/.test(html));
    assert.equal(escapeHtml(`<a href='x'>&`), "&lt;a href=&#39;x&#39;&gt;&amp;");
  });

  it("cleans bodies again: no scripts, frames, forms, handlers or script links", () => {
    const dirty = [
      '<p onclick="alert(1)">a</p>',
      "<script>alert(1)</script>",
      '<iframe src="https://evil"></iframe>',
      '<img src="x" onerror="alert(1)">',
      '<img src="https://ok/i.png" alt="i">',
      '<a href="javascript:alert(1)">j</a>',
      '<a href=" JaVaScRiPt:alert(1)">k</a>',
      '<a href="https://github.com/o/r/pull/1" class="issue-link">pr</a>',
      '<form action="https://evil"><input name="q"><button>go</button></form>',
      '<div style="position:fixed">s</div>',
      "<!-- <script>alert(1)</script> -->",
      "<svg><script>alert(1)</script><a xlink:href=\"javascript:alert(1)\">x</a></svg>",
      '<meta http-equiv="refresh" content="0;url=https://evil">',
      '<a href="#x" data-action="setState" data-value="closed" id="send-comment">close</a>',
      '<h2 id="user-content-notes">Notes</h2>',
    ].join("\n");
    const clean = sanitizeHtml(dirty);
    assert.ok(!/script/i.test(clean), clean);
    assert.ok(!/onclick|onerror|iframe|<form|<input|<button|<meta|style=/i.test(clean), clean);
    assert.ok(clean.includes('<img src="https://ok/i.png" alt="i">'));
    assert.ok(clean.includes('<a href="https://github.com/o/r/pull/1" class="issue-link">pr</a>'));
    assert.ok(clean.includes("<a>j</a>"));
    assert.ok(clean.includes("go"));
    assert.ok(clean.includes("<p>a</p>"));
    // A body cannot borrow the page's own buttons or text boxes.
    assert.ok(clean.includes('<a href="#x">close</a>'));
    assert.ok(!/data-action|send-comment/.test(clean));
    assert.ok(clean.includes('<h2 id="user-content-notes">'));
  });

  it("allows only its own script and styles by nonce, and images from the web", () => {
    const page = pageShell({ nonce: "abc123", cspSource: "vscode-resource:", title: "<t>", body: "" });
    assert.match(page, /default-src 'none'; img-src https: data: vscode-resource:; style-src 'nonce-abc123'; script-src 'nonce-abc123'; form-action 'none'; base-uri 'none';/);
    assert.ok(page.includes('<script nonce="abc123">'));
    assert.ok(!/<script src=/.test(page));
    assert.ok(page.includes("<title>&lt;t&gt;</title>"));
  });

  it("shows labels with a safe color and readable text", () => {
    assert.equal(labelChip({ name: "bug", color: "D73A4A" }), '<span class="label" data-bg="d73a4a" data-fg="#ffffff">bug</span>');
    assert.ok(labelChip({ name: "x", color: '"><script>' }).includes('data-bg="808080"'));
    assert.equal(labelTextColor("ffffff"), "#1f2328");
  });

  it("lays out the description, timeline and sidebar", () => {
    const html = renderIssueBody(
      data({
        issue: { ...issue, state: "closed", stateReason: "not_planned", bodyHtml: "" },
        timeline: [
          { kind: "commented", actor: "ayse", createdAt: "2026-12-21T00:00:00Z", bodyHtml: "<p>Looks good</p>" },
          {
            kind: "cross-referenced",
            actor: "onur",
            createdAt: "2026-12-21T00:00:00Z",
            source: { number: 7, title: "Fix", url: "javascript:alert(1)", isPullRequest: true, state: "merged", repository: "octo/repo" },
          },
        ],
        projects: { projects: [{ title: "Roadmap", url: "https://github.com/orgs/octo/projects/1", status: "Done" }], subIssues: { total: 3, completed: 1 }, parent: { number: 1, title: "Epic" } },
        todos: [{ id: "t1", label: "TODO: cache", where: "src/a.ts:3" }],
      }),
      s,
    );
    assert.ok(html.includes('<span class="badge not_planned">[notPlanned]</span>'));
    assert.ok(html.includes("[noDescription]"));
    assert.ok(html.includes("<p>Looks good</p>"));
    assert.ok(html.includes("octo/repo#7 Fix"));
    assert.ok(!html.includes("javascript:"));
    assert.ok(html.includes('<a href="https://github.com/orgs/octo/projects/1">Roadmap</a> <span class="muted">· Done</span>'));
    assert.ok(html.includes("1 / 3"));
    assert.ok(html.includes('data-action="openIssue" data-value="1"'));
    assert.ok(html.includes('data-action="openTodo" data-value="t1"'));
    // No editing in the read-only view.
    assert.ok(!/<textarea|data-action="(comment|setState|saveBody)"/.test(html));
  });

  it("asks for project access when projects could not be read", () => {
    assert.ok(renderIssueBody(data({ projects: undefined }), s).includes("[projectsNeedScope]"));
    assert.equal(renderMessage("<x>", { action: "refresh", label: "Go" }, true), '<p class="error">&lt;x&gt;</p><button data-action="refresh">Go</button>');
  });

  it("shows the editing buttons only when the issue can be edited", () => {
    const readOnly = renderIssueBody(data(), s);
    assert.ok(!/<textarea|data-action="(comment|setState|saveBody|editTitle|editLabels|editAssignees|editMilestone)"/.test(readOnly));
    const open = renderIssueBody(data({ editable: true }), s);
    for (const action of ["editTitle", "saveBody", "comment", "editLabels", "editAssignees", "editMilestone"]) {
      assert.ok(open.includes(`data-action="${action}"`), action);
    }
    assert.ok(open.includes('data-action="setState" data-value="closed">[closeIssue]'));
    assert.ok(open.includes('data-action="setState" data-value="not_planned">[closeNotPlanned]'));
    assert.ok(!open.includes('data-value="open"'));
    const closed = renderIssueBody(data({ editable: true, issue: { ...issue, state: "closed" } }), s);
    assert.ok(closed.includes('data-action="setState" data-value="open">[reopenIssue]'));
    assert.ok(!closed.includes('data-value="closed"'));
  });

  it("puts the description as written into its text box, escaped", () => {
    const html = renderIssueBody(data({ editable: true, issue: { ...issue, body: "</textarea><script>alert(1)</script> & **bold**" } }), s);
    assert.ok(html.includes('<textarea id="body-text" data-submit="save-body" aria-label="[description]">&lt;/textarea&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; **bold**</textarea>'));
    assert.ok(!html.includes("<script>"));
  });

  it("shows a failed change above the issue", () => {
    const html = renderIssueBody(data({ editable: true, error: "GitHub said <no>" }), s);
    assert.ok(html.includes('<div class="banner error" role="alert">GitHub said &lt;no&gt;</div>'));
    assert.ok(!renderIssueBody(data(), s).includes("banner"));
  });
});
