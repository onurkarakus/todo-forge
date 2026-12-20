import assert from "node:assert/strict";
import { describe, it } from "mocha";

import type { ProjectInfo } from "./githubApi";
import { placement, priorityOption, statusOption, withDueLine } from "./projectFields";

const board: ProjectInfo = {
  id: "PVT_1",
  title: "Roadmap",
  status: {
    id: "F_status",
    options: [
      { id: "s1", name: "Backlog" },
      { id: "s2", name: "Ready" },
      { id: "s3", name: "🏗 In progress" },
      { id: "s4", name: "Done" },
    ],
  },
  priority: { id: "F_prio", options: [{ id: "p0", name: "P0" }, { id: "p2", name: "P2" }] },
  due: { id: "F_due", name: "Target date" },
};

describe("project fields", () => {
  it("matches TodoForge statuses to the project's own names", () => {
    const options = board.status?.options ?? [];
    assert.equal(statusOption(options, "doing")?.id, "s3");
    assert.equal(statusOption(options, "todo")?.id, "s2");
    assert.equal(statusOption(options, "Done")?.id, "s4");
    assert.equal(statusOption(options, "in-progress")?.id, "s3");
    assert.equal(statusOption(options, "blocked"), undefined);
    assert.equal(priorityOption(board.priority?.options ?? [], "high")?.id, "p0");
    assert.equal(priorityOption(board.priority?.options ?? [], "low"), undefined);
  });

  it("sets Status, Priority and the due date, with Backlog when there is no status", () => {
    assert.deepEqual(placement(board, { status: "doing", priority: "medium", due: "2026-12-31" }), {
      writes: [
        { field: "F_status", option: "s3" },
        { field: "F_prio", option: "p2" },
        { field: "F_due", date: "2026-12-31" },
      ],
      priorityLabel: undefined,
      dueInBody: false,
    });
    assert.deepEqual(placement(board, {}).writes, [{ field: "F_status", option: "s1" }]);
  });

  it("falls back to a priority label and a due line when the project lacks the fields", () => {
    const bare: ProjectInfo = { id: "PVT_2", title: "Bare" };
    assert.deepEqual(placement(bare, { status: "doing", priority: "high", due: "2026-12-31" }), {
      writes: [],
      priorityLabel: "priority: high",
      dueInBody: true,
    });
    assert.equal(withDueLine("Body\n", "2026-12-31"), "Body\n\nDue: 2026-12-31");
    assert.equal(withDueLine("due 2026-12-31", "2026-12-31"), "due 2026-12-31");
    assert.equal(withDueLine("Body", undefined), "Body");
  });
});
