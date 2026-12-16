import assert from "node:assert/strict";
import { describe, it } from "mocha";

import {
  issueBody,
  issueUrlFor,
  MAX_ISSUE_URL_LENGTH,
  newIssueUrl,
  parseGitHubRemote,
  parseIssueNumber,
  parseRemoteConfig,
  parseRepositorySetting,
  pickGitHubRepo,
  ticketTemplate,
  type GitHubRepo,
  type IssueItem,
} from "./github";

const repo: GitHubRepo = { base: "https://github.com", owner: "octo-org", name: "octo-repo" };

const params = (url: string): URLSearchParams => new URL(url).searchParams;

describe("github", () => {
  it("reads github.com remotes in every common form", () => {
    for (const url of [
      "https://github.com/octo-org/octo-repo.git",
      "https://github.com/octo-org/octo-repo",
      "https://user@github.com/octo-org/octo-repo/",
      "git@github.com:octo-org/octo-repo.git",
      "ssh://git@github.com/octo-org/octo-repo.git",
      "git://github.com/octo-org/octo-repo.git",
    ]) {
      assert.deepEqual(parseGitHubRemote(url), repo, url);
    }
    assert.equal(parseGitHubRemote("https://gitlab.com/octo-org/octo-repo.git"), undefined);
    assert.equal(parseGitHubRemote("https://github.com/octo-org"), undefined);
    assert.equal(parseGitHubRemote("/srv/git/repo.git"), undefined);
  });

  it("reads the repository setting, including GitHub Enterprise", () => {
    assert.deepEqual(parseRepositorySetting("octo-org/octo-repo"), repo);
    assert.deepEqual(parseRepositorySetting("https://ghe.example.com/team/app.git"), {
      base: "https://ghe.example.com",
      owner: "team",
      name: "app",
    });
    assert.equal(parseRepositorySetting(""), undefined);
    assert.equal(parseRepositorySetting("http://ghe.example.com/team/app"), undefined);
    assert.equal(parseRepositorySetting("https://me:secret@ghe.example.com/team/app"), undefined);
    assert.equal(parseRepositorySetting("not a repo"), undefined);
  });

  it("prefers origin, then upstream, then any GitHub remote", () => {
    const remotes = parseRemoteConfig(
      [
        "remote.mirror.url https://gitlab.com/a/b.git",
        "remote.origin.url git@github.com:octo-org/octo-repo.git",
        "remote.upstream.url https://github.com/upstream-org/octo-repo.git",
      ].join("\n"),
    );
    assert.equal(remotes.length, 3);
    assert.deepEqual(pickGitHubRepo(remotes), repo);
    assert.deepEqual(pickGitHubRepo(remotes.filter((remote) => remote.name !== "origin")), {
      base: "https://github.com",
      owner: "upstream-org",
      name: "octo-repo",
    });
    assert.equal(pickGitHubRepo([{ name: "origin", url: "https://gitlab.com/a/b" }]), undefined);
  });

  it("builds a new-issue URL with labels and a project", () => {
    const url = newIssueUrl(repo, { title: "Cache it", body: "Body", labels: ["todo", " tech debt "], project: "octo-org/1" });
    assert.ok(url.startsWith("https://github.com/octo-org/octo-repo/issues/new?"));
    const query = params(url);
    assert.equal(query.get("title"), "Cache it");
    assert.equal(query.get("body"), "Body");
    assert.equal(query.get("labels"), "todo,tech debt");
    assert.equal(query.get("projects"), "octo-org/1");
    assert.equal(params(newIssueUrl(repo, { title: "t", body: "b", project: "octo-org" })).get("projects"), null);
  });

  const item: IssueItem = {
    tag: "TODO",
    text: "cache the price lookup",
    path: "src/price service.ts",
    line: 42,
    commit: "abc123",
    owner: "onur",
    due: "2026-12-01",
    priority: "high",
    labels: ["perf"],
  };

  it("puts one TODO in the title with a permalink in the body", () => {
    const query = params(issueUrlFor(repo, [item]).url);
    assert.equal(query.get("title"), "cache the price lookup");
    const body = query.get("body") ?? "";
    assert.match(body, /https:\/\/github\.com\/octo-org\/octo-repo\/blob\/abc123\/src\/price%20service\.ts#L42/);
    assert.match(body, /owner `onur` · due 2026-12-01 · priority high · labels `#perf`/);
  });

  it("leaves out the permalink without a pushed commit and the line for a notebook cell", () => {
    const plainBody = params(issueUrlFor(repo, [{ ...item, commit: undefined }]).url).get("body") ?? "";
    assert.doesNotMatch(plainBody, /blob/);
    assert.match(plainBody, /`src\/price service\.ts:42`/);
    const cellBody = params(issueUrlFor(repo, [{ ...item, path: "a.ipynb", cell: 3, line: 2 }]).url).get("body") ?? "";
    assert.match(cellBody, /blob\/abc123\/a\.ipynb\)/);
    assert.match(cellBody, /a\.ipynb · cell 3/);
  });

  it("makes a task list for several TODOs and keeps the URL short", () => {
    const many = Array.from({ length: 400 }, (_, index) => ({ ...item, text: `item ${index} @someone`, line: index + 1 }));
    const { url, included } = issueUrlFor(repo, many, { title: "Price service cleanup" });
    assert.ok(url.length <= MAX_ISSUE_URL_LENGTH, String(url.length));
    assert.ok(included > 1 && included < 400);
    const body = params(url).get("body") ?? "";
    assert.match(body, /^- \[ \] TODO: item 0 @​someone · /);
    assert.match(body, new RegExp(`…and ${400 - included} more\\.$`));
    assert.equal(params(url).get("title"), "Price service cleanup");
    const two = params(issueUrlFor(repo, [item, item]).url);
    assert.equal(two.get("title"), "2 TODOs");
  });

  it("builds the API issue body: one TODO as is, several as a task list", () => {
    assert.equal(issueBody(repo, []).included, 0);
    const one = issueBody(repo, [item]);
    assert.equal(one.included, 1);
    assert.doesNotMatch(one.body, /- \[ \]/);
    const two = issueBody(repo, [item, { ...item, line: 9 }]);
    assert.equal(two.included, 2);
    assert.equal(two.body.split("\n").length, 2);
    const long = "x".repeat(2000);
    const many = Array.from({ length: 100 }, (_, index) => ({ ...item, text: `${long} ${index}`, line: index + 1 }));
    const cut = issueBody(repo, many);
    assert.ok(cut.body.length <= 60000, String(cut.body.length));
    assert.ok(cut.included > 1 && cut.included < 100);
    assert.match(cut.body, new RegExp(`…and ${100 - cut.included} more\\.$`));
  });

  it("reads an issue number or URL", () => {
    assert.equal(parseIssueNumber("12"), 12);
    assert.equal(parseIssueNumber(" #12 "), 12);
    assert.equal(parseIssueNumber("https://github.com/octo-org/octo-repo/issues/12"), 12);
    assert.equal(parseIssueNumber("https://github.com/octo-org/octo-repo/issues/12#issuecomment-1"), 12);
    assert.equal(parseIssueNumber("0"), undefined);
    assert.equal(parseIssueNumber("twelve"), undefined);
  });

  it("makes a ticket URL template", () => {
    assert.equal(ticketTemplate(repo), "https://github.com/octo-org/octo-repo/issues/${token}");
  });
});
