// "Create GitHub Issue…" end to end in a real VS Code. The browser and the
// input boxes are stubbed, so nothing reaches GitHub; the test checks the
// form link that would open and the `#N` written back into the comments.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const vscode = require("vscode");

const workspace = process.env.TODOFORGE_IT_WORKSPACE;
const git = (...args) => execFileSync("git", args, { cwd: workspace, stdio: "pipe" }).toString().trim();

const waitFor = async (predicate, label, timeout = 20000) => {
  const started = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) {
      return value;
    }
    if (Date.now() - started > timeout) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

/** Replaces methods on a vscode namespace object and returns a restore function. */
const stub = (target, replacements) => {
  const saved = {};
  for (const [name, value] of Object.entries(replacements)) {
    saved[name] = target[name];
    target[name] = value;
    assert.equal(target[name], value, `could not stub ${name}`);
  }
  return () => Object.assign(target, saved);
};

const vbTodo = (api) =>
  waitFor(() => api.all().find((match) => match.relativePath === "vb/Module.vb" && match.text === "vb comment"), "the vb TODO");

const element = (match) => ({ type: "view", node: { id: match.id, kind: "match", label: match.text, count: 1, match, children: [] } });

describe("Create GitHub Issue in VS Code", function () {
  let api;
  let opened;
  let boxes;
  let restore = [];

  before(async () => {
    api = await vscode.extensions.getExtension("onurkarakus.todoforge").activate();
    await waitFor(() => api.scanned(), "first scan");
    git("remote", "add", "origin", "https://github.com/example-org/sample-app.git");
    // HEAD is on a remote-tracking branch, so clean files get permalinks.
    git("update-ref", "refs/remotes/origin/feature", "HEAD");
    const config = vscode.workspace.getConfiguration("todoforge");
    await config.update("github.labels", ["todo"], vscode.ConfigurationTarget.Workspace);
    await config.update("github.project", "example-org/1", vscode.ConfigurationTarget.Workspace);
  });

  beforeEach(() => {
    opened = [];
    boxes = [];
    restore = [
      stub(vscode.env, {
        openExternal: async (target) => {
          opened.push(target);
          return true;
        },
      }),
      stub(vscode.window, {
        showInputBox: async (options) => {
          const answer = boxes.shift();
          if (typeof answer === "string" && options?.validateInput) {
            assert.equal(await options.validateInput(answer), undefined, `"${answer}" passes validation`);
          }
          return answer;
        },
        // "Make Links" and the other notices: dismissed.
        showInformationMessage: async () => undefined,
      }),
    ];
  });

  afterEach(async () => {
    for (const undo of restore) {
      undo();
    }
    for (const document of vscode.workspace.textDocuments.filter((item) => item.isDirty)) {
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  after(async () => {
    git("remote", "remove", "origin");
    git("update-ref", "-d", "refs/remotes/origin/feature");
    const config = vscode.workspace.getConfiguration("todoforge");
    await config.update("github.labels", undefined, vscode.ConfigurationTarget.Workspace);
    await config.update("github.project", undefined, vscode.ConfigurationTarget.Workspace);
  });

  it("registers the command", async () => {
    assert.ok((await vscode.commands.getCommands(true)).includes("todoforge.createGitHubIssue"));
  });

  it("opens a filled new-issue form for one TODO and writes the issue number back", async () => {
    const todo = await vbTodo(api);
    boxes.push("#42");
    await vscode.commands.executeCommand("todoforge.createGitHubIssue", element(todo));

    assert.equal(opened.length, 1);
    assert.equal(typeof opened[0], "string", "the link is passed as a string so its query stays encoded");
    const url = new URL(opened[0]);
    assert.equal(`${url.origin}${url.pathname}`, "https://github.com/example-org/sample-app/issues/new");
    assert.deepEqual([...url.searchParams.keys()].sort(), ["body", "labels", "projects", "title"]);
    assert.equal(url.searchParams.get("title"), "vb comment");
    assert.equal(url.searchParams.get("labels"), "todo");
    assert.equal(url.searchParams.get("projects"), "example-org/1");
    const head = git("rev-parse", "HEAD");
    assert.equal(
      url.searchParams.get("body"),
      `TODO in [\`vb/Module.vb:1\`](https://github.com/example-org/sample-app/blob/${head}/vb/Module.vb#L1)`,
    );

    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(todo.uri));
    assert.equal(document.lineAt(0).text, "' TODO: #42 vb comment");
    assert.ok(document.isDirty, "the edit is left for the user to save");
  });

  it("puts several selected TODOs into one issue with a task list", async () => {
    const texts = ["implement caching", "broken", "fix this"];
    const picked = texts.map((text) => api.all().find((match) => match.relativePath === "src/Program.cs" && match.text === text));
    assert.ok(picked.every(Boolean), "fixture TODOs found");
    boxes.push("Cleanup in Program.cs", "https://github.com/example-org/sample-app/issues/43");
    const elements = picked.map(element);
    await vscode.commands.executeCommand("todoforge.createGitHubIssue", elements[0], elements);

    assert.equal(opened.length, 1);
    const url = new URL(opened[0]);
    assert.equal(url.searchParams.get("title"), "Cleanup in Program.cs");
    const body = url.searchParams.get("body").split("\n").filter((line) => line.startsWith("- [ ] "));
    assert.equal(body.length, 3);
    // Program.cs has uncommitted changes, so no permalinks: a plain path:line instead.
    assert.match(body[0], /^- \[ \] TODO: implement caching · `src\/Program\.cs:\d+`$/);
    assert.match(body[1], /^- \[ \] FIXME: broken · `src\/Program\.cs:\d+`$/);
    assert.ok(!body.some((line) => line.includes("/blob/")));

    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(picked[0].uri));
    const lines = picked.map((match) => document.lineAt(match.line).text.trim());
    assert.deepEqual(lines, ["// TODO: #43 implement caching", "/* FIXME: #43 broken */", "// FIXME@urgent: #43 fix this"]);
  });

  it("offers to turn issue numbers into links", async () => {
    const todo = await vbTodo(api);
    boxes.push("7");
    restore.push(stub(vscode.window, { showInformationMessage: async (message, ...items) => (/into links/.test(message) ? items[0] : undefined) }));
    await vscode.commands.executeCommand("todoforge.createGitHubIssue", element(todo));
    const config = () => vscode.workspace.getConfiguration("todoforge");
    try {
      await waitFor(() => config().get("general.ticketUrl") === "https://github.com/example-org/sample-app/issues/${token}", "ticketUrl", 5000);
    } finally {
      await config().update("general.ticketUrl", undefined, vscode.ConfigurationTarget.Workspace);
    }
  });

  it("does nothing more when the number prompt is skipped", async () => {
    const todo = await vbTodo(api);
    boxes.push(undefined);
    await vscode.commands.executeCommand("todoforge.createGitHubIssue", element(todo));
    assert.equal(opened.length, 1);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(todo.uri));
    assert.equal(document.lineAt(0).text, "' TODO: vb comment");
    assert.ok(!document.isDirty);
  });
});
