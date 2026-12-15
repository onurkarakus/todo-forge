import assert from "node:assert/strict";
import { describe, it } from "mocha";

import { parseStatusStyles } from "./statusStyles";

describe("status styles", () => {
  it("reads the default: done struck through and faded", () => {
    const styles = parseStatusStyles({ done: { strikethrough: true, opacity: 0.6 } });
    assert.deepEqual(styles.get("done"), { strikethrough: true, opacity: 0.6, color: undefined, themeColor: false, italic: false });
  });

  it("accepts ~names, any case, and theme or CSS colors", () => {
    const styles = parseStatusStyles({ "~Doing": { italic: true, color: "charts.yellow" }, backlog: { color: "#888" } });
    assert.equal(styles.get("doing")?.themeColor, true);
    assert.equal(styles.get("doing")?.italic, true);
    assert.equal(styles.get("backlog")?.themeColor, false);
  });

  it("drops styles that change nothing and values out of range", () => {
    const styles = parseStatusStyles({ todo: {}, done: { opacity: 1 }, doing: { opacity: 0.05, strikethrough: "yes" }, "bad name": { italic: true } });
    assert.equal(styles.size, 0);
    assert.equal(parseStatusStyles(undefined).size, 0);
    assert.equal(parseStatusStyles("done").size, 0);
  });

  it("turns the done style off when the user sets it back to plain", () => {
    // VS Code merges object settings with the default, so `{}` alone keeps done struck through.
    const styles = parseStatusStyles({ done: { strikethrough: false, opacity: 1 } });
    assert.equal(styles.has("done"), false);
  });
});
