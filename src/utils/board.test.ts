import assert from "node:assert/strict";
import { describe, it } from "mocha";

import { filterBoard, groupBoard, groupChoices, parseBoardFilter, timelineFields, timelineModel } from "./board";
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
  { name: "Status", type: "singleSelect", options: ["Backlog", "In Progress", "Done"] },
  { name: "Start date", type: "date" },
  { name: "Target date", type: "date" },
  { name: "Sprint", type: "iteration" },
];

const items = [
  item("1", { fields: { Status: "Done", "Start date": "2026-12-01", "Target date": "2026-12-10" }, labels: [{ name: "bug", color: "d73a4a" }], state: "closed" }),
  item("2", { fields: { Status: "In Progress", "Target date": "2027-01-05" }, assignees: ["onur"], milestone: "v1.7" }),
  item("3", { fields: {}, title: "Write docs" }),
  item("4", { isPullRequest: true, fields: { Status: "Backlog" } }),
];

const ids = (list: readonly BoardItem[]): string[] => list.map((entry) => entry.id);

describe("project board", () => {
  it("parses filter terms with negation and quotes", () => {
    assert.deepEqual(parseBoardFilter('status:"In Progress" -is:closed docs'), [
      { key: "status", value: "In Progress", negate: false },
      { key: "is", value: "closed", negate: true },
      { key: "text", value: "docs", negate: false },
    ]);
  });

  it("filters by text, label, assignee, state, kind and any project field", () => {
    assert.deepEqual(ids(filterBoard(items, "docs")), ["3"]);
    assert.deepEqual(ids(filterBoard(items, "label:bug")), ["1"]);
    assert.deepEqual(ids(filterBoard(items, "assignee:@onur")), ["2"]);
    assert.deepEqual(ids(filterBoard(items, "-is:closed is:issue")), ["2", "3"]);
    assert.deepEqual(ids(filterBoard(items, "is:pr")), ["4"]);
    assert.deepEqual(ids(filterBoard(items, 'status:"in progress"')), ["2"]);
    assert.deepEqual(ids(filterBoard(items, "target-date:2026-12-10")), ["1"]);
    assert.deepEqual(ids(filterBoard(items, "status:")), ["3"], "an empty value finds items without it");
    assert.deepEqual(ids(filterBoard(items, "milestone:v1.7")), ["2"]);
  });

  it("groups by a single-select field in option order, with the empty group last", () => {
    assert.deepEqual(groupChoices(fields), ["Status", "Sprint", "milestone", "none"]);
    const groups = groupBoard(items, "Status", fields);
    assert.deepEqual(groups.map((group) => [group.name, group.empty, ids(group.items)]), [
      ["Backlog", false, ["4"]],
      ["In Progress", false, ["2"]],
      ["Done", false, ["1"]],
      ["", true, ["3"]],
    ]);
    assert.equal(groupBoard(items, "none", fields)[0]?.items.length, 4);
  });

  it("lays out a timeline from start and target dates with a Today line", () => {
    assert.deepEqual(timelineFields(fields), { start: "Start date", end: "Target date" });
    assert.deepEqual(timelineFields([{ name: "Sprint", type: "iteration" }]), { start: "Sprint:start", end: "Sprint:end" });
    const model = timelineModel(items, fields, "2026-12-14", (month, year) => `${month + 1}/${year}`);
    assert.equal(model.from, "2026-12-01");
    assert.equal(model.to, "2027-01-31");
    assert.deepEqual(model.months.map((month) => month.label), ["12/2026", "1/2027"]);
    assert.deepEqual(ids(model.rows.map((row) => row.item)), ["1", "2"]);
    assert.equal(model.rows[0]?.left, 0);
    assert.equal(model.rows[1]?.single, true);
    assert.deepEqual(ids(model.undated), ["3", "4"]);
    assert.ok(model.today !== undefined && model.today > 0 && model.today < 100);
  });
});
