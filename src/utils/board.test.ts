import assert from "node:assert/strict";
import { describe, it } from "mocha";

import { columnField, filterBoard, groupBoard, issueTarget, parseBoardFilter, sameHostUrl, tableColumns } from "./board";
import type { BoardField, BoardItem } from "./githubApi";

const item = (id: string, overrides: Partial<BoardItem> = {}): BoardItem => ({
  id,
  number: Number(id),
  title: `Item ${id}`,
  url: `https://github.com/o/r/issues/${id}`,
  state: "open",
  isPullRequest: false,
  repository: "o/r",
  assignees: [],
  labels: [],
  fields: {},
  ...overrides,
});

const fields: BoardField[] = [
  { name: "Title", type: "other" },
  { name: "Status", type: "singleSelect", options: ["Backlog", "In Progress", "Done"] },
  { name: "Priority", type: "singleSelect", options: ["High", "Low"] },
  { name: "Start date", type: "date" },
  { name: "Target date", type: "date" },
  { name: "Sprint", type: "iteration" },
  { name: "Labels", type: "other" },
];

const items = [
  item("1", { fields: { Status: "Done", "Start date": "2026-12-01", "Target date": "2026-12-10" }, labels: [{ name: "bug", color: "d73a4a" }], state: "closed" }),
  item("2", { fields: { Status: "In Progress", "Target date": "2027-01-05" }, assignees: ["onur"], milestone: "v1.7" }),
  item("3", { fields: {}, title: "Write docs" }),
  item("4", { isPullRequest: true, fields: { Status: "Backlog" } }),
  item("5", { number: undefined, state: "draft", repository: "", fields: { Status: "Backlog" }, title: "An idea" }),
];

const ids = (list: readonly BoardItem[]): string[] => list.map((entry) => entry.id);

describe("project board", () => {
  it("parses filter terms with negation and quotes", () => {
    assert.deepEqual(parseBoardFilter('status:"In Progress" -is:closed docs'), [
      { key: "status", value: "In Progress", negate: false },
      { key: "is", value: "closed", negate: true },
      { key: "text", value: "docs", negate: false },
    ]);
    assert.deepEqual(parseBoardFilter("  "), []);
    assert.deepEqual(parseBoardFilter("-"), [{ key: "text", value: "-", negate: false }]);
  });

  it("filters by text, label, assignee, state, kind and any project field", () => {
    assert.deepEqual(ids(filterBoard(items, "")), ["1", "2", "3", "4", "5"]);
    assert.deepEqual(ids(filterBoard(items, "docs")), ["3"]);
    assert.deepEqual(ids(filterBoard(items, "#2")), ["2"]);
    assert.deepEqual(ids(filterBoard(items, "label:BUG")), ["1"]);
    assert.deepEqual(ids(filterBoard(items, "assignee:@onur")), ["2"]);
    assert.deepEqual(ids(filterBoard(items, "-is:closed is:issue")), ["2", "3"]);
    assert.deepEqual(ids(filterBoard(items, "is:pr")), ["4"]);
    assert.deepEqual(ids(filterBoard(items, "is:draft")), ["5"]);
    assert.deepEqual(ids(filterBoard(items, 'status:"in progress"')), ["2"]);
    assert.deepEqual(ids(filterBoard(items, "target-date:2026-12-10")), ["1"]);
    assert.deepEqual(ids(filterBoard(items, "status:")), ["3"], "an empty value finds items without it");
    assert.deepEqual(ids(filterBoard(items, "milestone:v1.7")), ["2"]);
    assert.deepEqual(ids(filterBoard(items, "status:Backlog -is:pr")), ["5"]);
    assert.deepEqual(ids(filterBoard(items, "is:nonsense")), []);
  });

  it("makes columns from Status in option order, with the items without a status last", () => {
    assert.equal(columnField(fields), "Status");
    assert.equal(columnField([{ name: "Stage", type: "singleSelect" }]), "Stage");
    assert.equal(columnField([{ name: "Due", type: "date" }]), undefined);
    const groups = groupBoard(items, "Status", fields);
    assert.deepEqual(
      groups.map((group) => [group.name, group.empty, ids(group.items)]),
      [
        ["Backlog", false, ["4", "5"]],
        ["In Progress", false, ["2"]],
        ["Done", false, ["1"]],
        ["", true, ["3"]],
      ],
    );
    assert.deepEqual(groupBoard(filterBoard(items, "is:closed"), "Status", fields).map((group) => group.items.length), [0, 0, 1], "empty columns stay");
    assert.equal(groupBoard(items, undefined, fields)[0]?.items.length, 5);
  });

  it("keeps a value that is no longer an option as its own column", () => {
    const groups = groupBoard([item("9", { fields: { Status: "Archived" } })], "Status", fields);
    assert.deepEqual(groups.map((group) => group.name), ["Backlog", "In Progress", "Done", "Archived"]);
  });

  it("shows project fields as table columns and leaves out GitHub's own", () => {
    assert.deepEqual(tableColumns(fields), ["Status", "Priority", "Start date", "Target date", "Sprint"]);
  });

  it("opens only issues and pages on the same GitHub", () => {
    const dotcom = { base: "https://github.com", owner: "o", name: "r" };
    const enterprise = { base: "https://git.acme.dev", owner: "o", name: "r" };
    assert.deepEqual(issueTarget("octo/other#12", dotcom), { repo: { base: "https://github.com", owner: "octo", name: "other" }, number: 12 });
    assert.deepEqual(issueTarget("octo/other#12", enterprise)?.repo.base, "https://git.acme.dev");
    assert.equal(issueTarget("octo/other#x", dotcom), undefined);
    assert.equal(issueTarget("https://evil/a/b#1", dotcom), undefined);
    assert.equal(sameHostUrl("https://github.com/o/r/pull/8", dotcom), true);
    assert.equal(sameHostUrl("https://github.com.evil.dev/x", dotcom), false);
    assert.equal(sameHostUrl("http://github.com/o/r", dotcom), false);
    assert.equal(sameHostUrl("javascript:alert(1)", dotcom), false);
    assert.equal(sameHostUrl("https://git.acme.dev/o/r/pull/1", enterprise), true);
  });
});
