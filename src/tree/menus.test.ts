import { strict as assert } from "node:assert";
import fs from "node:fs";
import path from "node:path";

interface MenuEntry {
  command?: string;
  when?: string;
}

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")) as {
  contributes: { menus: Record<string, MenuEntry[]> };
};

/** The `viewItem =~ /.../` part of a when clause, as a RegExp. */
const viewItemRegex = (when: string | undefined): RegExp | undefined => {
  const found = /viewItem =~ \/(.+?)\/(?:\s|$)/.exec(when ?? "");
  return found ? new RegExp(found[1] ?? "") : undefined;
};

describe("tree item menus", () => {
  // Tree items get a `-ticket` suffix when the TODO has a ticket link (see todoTreeProvider contextValue).
  const items = ["match", "match-pinned", "markdown", "markdown-pinned", "code", "code-pinned", "pin"];

  it("keeps every item action on TODOs that have a ticket link", () => {
    const entries = manifest.contributes.menus["view/item/context"] ?? [];
    for (const entry of entries) {
      const regex = viewItemRegex(entry.when);
      if (!regex) {
        continue;
      }
      for (const item of items.filter((value) => regex.test(value))) {
        assert.ok(regex.test(`${item}-ticket`), `${entry.command} shows for ${item} but not for ${item}-ticket`);
      }
    }
  });
});
