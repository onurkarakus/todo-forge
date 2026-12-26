import assert from "node:assert/strict";
import { describe, it } from "mocha";

import type { GitHubRepo } from "./github";
import {
  apiBase,
  boardFieldsFrom,
  boardItemFrom,
  createGitHubClient,
  errorFromResponse,
  GitHubApiError,
  issueDetailFrom,
  issuePatchPayload,
  parseProject,
  projectInfoFrom,
  quickLabels,
  timelineEventFrom,
  type HttpRequest,
  type HttpResponse,
} from "./githubApi";

const repo: GitHubRepo = { base: "https://github.com", owner: "octo", name: "repo" };

/** Records requests and answers from a queue; nothing reaches GitHub. */
const fake = (answers: HttpResponse[]): { requests: HttpRequest[]; transport: (request: HttpRequest) => Promise<HttpResponse> } => {
  const requests: HttpRequest[] = [];
  return {
    requests,
    transport: async (request) => {
      requests.push(request);
      const next = answers.shift();
      if (!next) {
        throw new Error("unexpected request");
      }
      return next;
    },
  };
};

const ok = (body: unknown, status = 200): HttpResponse => ({ status, headers: {}, body: JSON.stringify(body) });

describe("github api", () => {
  it("uses api.github.com, or /api/v3 on GitHub Enterprise", () => {
    assert.equal(apiBase(repo), "https://api.github.com");
    assert.equal(apiBase({ base: "https://git.example.com", owner: "o", name: "r" }), "https://git.example.com/api/v3");
  });

  it("creates an issue with the token in the header and returns its number", async () => {
    const { requests, transport } = fake([ok({ id: 11, number: 5, node_id: "I_5", html_url: "https://github.com/octo/repo/issues/5" }, 201)]);
    const client = createGitHubClient(repo, "secret", transport, "TodoForge/test");
    const created = await client.createIssue({ title: "T", body: "B", labels: ["bug"], assignees: [] });
    assert.deepEqual(created, { id: 11, number: 5, nodeId: "I_5", url: "https://github.com/octo/repo/issues/5" });
    const request = requests[0] as HttpRequest;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://api.github.com/repos/octo/repo/issues");
    assert.equal(request.headers.Authorization, "Bearer secret");
    assert.equal(request.headers["User-Agent"], "TodoForge/test");
    assert.equal(request.headers["X-GitHub-Api-Version"], "2022-11-28");
    assert.deepEqual(JSON.parse(request.body ?? "{}"), { title: "T", body: "B", labels: ["bug"] });
  });

  it("fails clearly when GitHub answers without an issue number", async () => {
    const { transport } = fake([ok({}, 201)]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    await assert.rejects(client.createIssue({ title: "T", body: "" }), (error: unknown) => error instanceof GitHubApiError && error.kind === "server");
  });

  it("reads labels page by page and stops at a short page", async () => {
    const full = Array.from({ length: 100 }, (_, index) => ({ name: `l${index}`, color: "ededed", description: null }));
    const { requests, transport } = fake([ok(full), ok([{ name: "bug", color: "d73a4a", description: "Broken" }])]);
    const labels = await createGitHubClient(repo, "t", transport, "ua").listLabels();
    assert.equal(labels.length, 101);
    assert.deepEqual(labels[100], { name: "bug", color: "d73a4a", description: "Broken" });
    assert.equal(labels[0]?.description, "");
    assert.equal(requests.length, 2);
    assert.match(requests[1]?.url ?? "", /\/labels\?per_page=100&page=2$/);
  });

  it("reads open and closed milestones and sends the milestone number", async () => {
    const { requests, transport } = fake([
      ok([
        { number: 3, title: "v1.7", state: "open" },
        { number: 1, title: "v1.6", state: "closed" },
        { title: "broken" },
      ]),
      ok({ id: 1, number: 9 }, 201),
    ]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    assert.deepEqual(await client.listMilestones(), [
      { number: 3, title: "v1.7", open: true },
      { number: 1, title: "v1.6", open: false },
    ]);
    assert.match(requests[0]?.url ?? "", /\/milestones\?state=all&per_page=100&page=1$/);
    await client.createIssue({ title: "T", body: "", milestone: 3 });
    assert.deepEqual(JSON.parse(requests[1]?.body ?? "{}"), { title: "T", body: "", milestone: 3 });
  });

  it("reads the logins that can be assigned", async () => {
    const { requests, transport } = fake([ok([{ login: "onur" }, { login: "octocat" }, { id: 3 }])]);
    assert.deepEqual(await createGitHubClient(repo, "t", transport, "ua").listAssignees(), ["onur", "octocat"]);
    assert.match(requests[0]?.url ?? "", /\/repos\/octo\/repo\/assignees\?per_page=100&page=1$/);
  });

  it("links a sub-issue by the child's id", async () => {
    const { requests, transport } = fake([ok({}, 201)]);
    await createGitHubClient(repo, "t", transport, "ua").addSubIssue(7, 1234);
    assert.equal(requests[0]?.method, "POST");
    assert.equal(requests[0]?.url, "https://api.github.com/repos/octo/repo/issues/7/sub_issues");
    assert.deepEqual(JSON.parse(requests[0]?.body ?? "{}"), { sub_issue_id: 1234 });
  });

  it("finds a project's Status, Priority and due date fields over GraphQL", async () => {
    const { requests, transport } = fake([
      ok({
        data: {
          repositoryOwner: {
            projectV2: {
              id: "PVT_1",
              title: "Roadmap",
              fields: {
                nodes: [
                  { id: "F_title", name: "Title", dataType: "TITLE" },
                  { id: "F_status", name: "Status", options: [{ id: "o1", name: "Backlog" }, { id: "o2", name: "In progress" }] },
                  { id: "F_prio", name: "Priority", options: [{ id: "p1", name: "High" }] },
                  { id: "F_start", name: "Start date", dataType: "DATE" },
                  { id: "F_due", name: "Due date", dataType: "DATE" },
                ],
              },
            },
          },
        },
      }),
    ]);
    const project = await createGitHubClient(repo, "t", transport, "ua").findProject("octo", 3);
    assert.equal(requests[0]?.url, "https://api.github.com/graphql");
    assert.deepEqual(JSON.parse(requests[0]?.body ?? "{}").variables, { login: "octo", number: 3 });
    assert.equal(project.title, "Roadmap");
    assert.deepEqual(project.status?.options.map((option) => option.name), ["Backlog", "In progress"]);
    assert.equal(project.priority?.id, "F_prio");
    // "Start date" is a date field but not a due date.
    assert.deepEqual(project.due, { id: "F_due", name: "Due date" });
    assert.equal(projectInfoFrom({}), undefined);
  });

  it("turns GraphQL errors into typed errors, a missing project scope among them", async () => {
    const { transport } = fake([
      ok({ errors: [{ type: "INSUFFICIENT_SCOPES", message: "Your token has not been granted the required scopes" }] }),
      ok({ data: { repositoryOwner: { projectV2: null } } }),
      ok({ errors: [{ message: "Something else" }] }),
    ]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    await assert.rejects(client.findProject("octo", 1), (error: unknown) => error instanceof GitHubApiError && error.kind === "scope");
    await assert.rejects(client.findProject("octo", 2), (error: unknown) => error instanceof GitHubApiError && error.kind === "notFound");
    await assert.rejects(client.listProjects("octo"), (error: unknown) => error instanceof GitHubApiError && error.kind === "graphql");
  });

  it("lists open projects and adds an issue to one with its field values", async () => {
    const { requests, transport } = fake([
      ok({ data: { repositoryOwner: { projectsV2: { nodes: [{ number: 1, title: "Old", closed: true }, { number: 2, title: "Now", closed: false }] } } } }),
      ok({ data: { addProjectV2ItemById: { item: { id: "PVTI_9" } } } }),
      ok({ data: { updateProjectV2ItemFieldValue: { clientMutationId: null } } }),
      ok({ data: { updateProjectV2ItemFieldValue: { clientMutationId: null } } }),
    ]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    assert.deepEqual(await client.listProjects("octo"), [{ number: 2, title: "Now" }]);
    assert.equal(await client.addToProject("PVT_1", "I_5"), "PVTI_9");
    await client.setOption("PVT_1", "PVTI_9", "F_status", "o2");
    await client.setDate("PVT_1", "PVTI_9", "F_due", "2026-12-31");
    assert.deepEqual(JSON.parse(requests[2]?.body ?? "{}").variables.value, { singleSelectOptionId: "o2" });
    assert.deepEqual(JSON.parse(requests[3]?.body ?? "{}").variables.value, { date: "2026-12-31" });
  });

  it("reads a project as owner/number", () => {
    assert.deepEqual(parseProject(" octo-org/12 "), { owner: "octo-org", number: 12 });
    assert.equal(parseProject("octo-org/0"), undefined);
    assert.equal(parseProject("octo-org"), undefined);
    assert.equal(parseProject("https://github.com/orgs/octo/projects/1"), undefined);
  });

  it("reads many issue states in one GraphQL request and skips pull requests", async () => {
    const { requests, transport } = fake([
      ok({
        data: {
          repository: {
            i4: { __typename: "Issue", number: 4, state: "CLOSED", updatedAt: "2026-12-20T10:00:00Z" },
            i5: { __typename: "PullRequest" },
            i6: null,
          },
        },
      }),
    ]);
    const states = await createGitHubClient(repo, "t", transport, "ua").issueStates([4, 5, 6, 4, -1]);
    assert.equal(requests.length, 1);
    const query = String(JSON.parse(requests[0]?.body ?? "{}").query);
    assert.match(query, /i4: issueOrPullRequest\(number: 4\)/);
    assert.doesNotMatch(query, /number: -1/);
    assert.deepEqual([...states.values()], [{ number: 4, closed: true, updatedAt: "2026-12-20T10:00:00Z", assignees: [] }]);
  });

  it("asks for changed issues with the ETag and treats 304 as nothing new", async () => {
    const { requests, transport } = fake([
      { status: 200, headers: { etag: 'W/"abc"' }, body: JSON.stringify([{ number: 4, state: "open", updated_at: "x" }, { number: 9, pull_request: {} }]) },
      { status: 304, headers: {}, body: "" },
    ]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    const first = await client.changedSince("2026-12-20T00:00:00Z");
    assert.deepEqual(first, { notModified: false, etag: 'W/"abc"', issues: [{ number: 4, closed: false, updatedAt: "x", assignees: [] }] });
    assert.match(requests[0]?.url ?? "", /since=2026-12-20T00%3A00%3A00Z/);
    const second = await client.changedSince("2026-12-20T00:00:00Z", 'W/"abc"');
    assert.equal(requests[1]?.headers["If-None-Match"], 'W/"abc"');
    assert.deepEqual(second, { notModified: true, etag: 'W/"abc"', issues: [] });
  });

  it("closes an issue as completed and reopens it", async () => {
    const { requests, transport } = fake([ok({}), ok({})]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    await client.setIssueState(4, true);
    await client.setIssueState(4, false);
    assert.equal(requests[0]?.method, "PATCH");
    assert.equal(requests[0]?.url, "https://api.github.com/repos/octo/repo/issues/4");
    assert.deepEqual(JSON.parse(requests[0]?.body ?? "{}"), { state: "closed", state_reason: "completed" });
    assert.deepEqual(JSON.parse(requests[1]?.body ?? "{}"), { state: "open", state_reason: "reopened" });
  });

  it("reads assignees and the project's due date with the issue states", async () => {
    const { requests, transport } = fake([
      ok({
        data: {
          repository: {
            i4: {
              __typename: "Issue",
              number: 4,
              state: "OPEN",
              updatedAt: "u",
              assignees: { nodes: [{ login: "onur" }, { login: "ayse" }] },
              projectItems: {
                nodes: [
                  { id: "other", project: { id: "PVT_9" } },
                  { id: "PVTI_4", project: { id: "PVT_1" }, fieldValueByName: { date: "2026-12-31T00:00:00Z" } },
                ],
              },
            },
          },
        },
      }),
    ]);
    const states = await createGitHubClient(repo, "t", transport, "ua").issueStates([4], { id: "PVT_1", dueField: "Due date" });
    assert.deepEqual(states.get(4), { number: 4, closed: false, updatedAt: "u", assignees: ["onur", "ayse"], itemId: "PVTI_4", due: "2026-12-31" });
    const body = JSON.parse(requests[0]?.body ?? "{}");
    assert.equal(body.variables.due, "Due date");
    assert.match(String(body.query), /\$due: String!/);
  });

  it("sets assignees and clears a project date", async () => {
    const { requests, transport } = fake([ok({}), ok({ data: {} })]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    await client.setAssignees(4, []);
    await client.clearDate("PVT_1", "PVTI_4", "F_due");
    assert.deepEqual(JSON.parse(requests[0]?.body ?? "{}"), { assignees: [] });
    assert.match(String(JSON.parse(requests[1]?.body ?? "{}").query), /clearProjectV2ItemFieldValue/);
  });

  it("reads an issue with its rendered body", async () => {
    const { requests, transport } = fake([
      ok({
        number: 42,
        node_id: "I_42",
        title: "Cache the config",
        body: "**bold**",
        body_html: "<p><strong>bold</strong></p>",
        state: "closed",
        state_reason: "completed",
        html_url: "https://github.com/octo/repo/issues/42",
        user: { login: "onur" },
        created_at: "2026-12-20T10:00:00Z",
        labels: [{ name: "perf", color: "ededed" }, { nope: true }],
        assignees: [{ login: "ayse" }],
        milestone: { number: 3, title: "v1.7" },
        comments: 2,
      }),
    ]);
    const issue = await createGitHubClient(repo, "t", transport, "ua").getIssue(42);
    assert.equal(requests[0]?.headers.Accept, "application/vnd.github.full+json");
    assert.deepEqual(issue, {
      number: 42,
      nodeId: "I_42",
      title: "Cache the config",
      body: "**bold**",
      bodyHtml: "<p><strong>bold</strong></p>",
      state: "closed",
      stateReason: "completed",
      url: "https://github.com/octo/repo/issues/42",
      author: "onur",
      createdAt: "2026-12-20T10:00:00Z",
      labels: [{ name: "perf", color: "ededed" }],
      assignees: ["ayse"],
      milestone: "v1.7",
      milestoneNumber: 3,
      comments: 2,
      isPullRequest: false,
    });
    assert.throws(() => issueDetailFrom({}), GitHubApiError);
  });

  it("edits an issue with only the fields given", async () => {
    const { requests, transport } = fake([ok({ number: 42, title: "New", state: "open" }), ok({ number: 42, title: "New", state: "closed" }), ok({ number: 42 })]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    const issue = await client.updateIssue(42, { title: "New", body: "", labels: ["bug"], assignees: [], milestone: null });
    assert.equal(issue.title, "New");
    assert.equal(requests[0]?.method, "PATCH");
    assert.match(requests[0]?.url ?? "", /\/repos\/octo\/repo\/issues\/42$/);
    assert.equal(requests[0]?.headers.Accept, "application/vnd.github.full+json");
    assert.deepEqual(JSON.parse(requests[0]?.body ?? ""), { title: "New", body: "", labels: ["bug"], assignees: [], milestone: null });
    await client.updateIssue(42, { state: "closed", stateReason: "not_planned" });
    assert.deepEqual(JSON.parse(requests[1]?.body ?? ""), { state: "closed", state_reason: "not_planned" });
    await client.updateIssue(42, { state: "open" });
    assert.deepEqual(JSON.parse(requests[2]?.body ?? ""), { state: "open", state_reason: "reopened" });
  });

  it("posts a comment", async () => {
    const { requests, transport } = fake([ok({ id: 1 })]);
    await createGitHubClient(repo, "t", transport, "ua").addComment(42, "Looks **good**");
    assert.equal(requests[0]?.method, "POST");
    assert.match(requests[0]?.url ?? "", /\/repos\/octo\/repo\/issues\/42\/comments$/);
    assert.deepEqual(JSON.parse(requests[0]?.body ?? ""), { body: "Looks **good**" });
  });

  it("sends the reason with a state change", () => {
    assert.deepEqual(issuePatchPayload({ state: "closed" }), { state: "closed", state_reason: "completed" });
    assert.deepEqual(issuePatchPayload({ milestone: 3 }), { milestone: 3 });
    assert.deepEqual(issuePatchPayload({}), {});
  });

  it("keeps the timeline events the view shows and drops the rest", async () => {
    const { requests, transport } = fake([
      ok([
        { event: "commented", user: { login: "ayse" }, created_at: "c1", body_html: "<p>hi</p>" },
        { event: "subscribed", actor: { login: "x" } },
        { event: "labeled", actor: { login: "onur" }, created_at: "c2", label: { name: "bug", color: "d73a4a" } },
        {
          event: "cross-referenced",
          actor: { login: "onur" },
          created_at: "c3",
          source: { issue: { number: 7, title: "Fix", html_url: "u", pull_request: { merged_at: "m" }, state: "closed", repository: { full_name: "octo/repo" } } },
        },
        { event: "referenced", actor: { login: "onur" }, created_at: "c4", commit_id: "abcdef1234" },
      ]),
    ]);
    const events = await createGitHubClient(repo, "t", transport, "ua").timeline(42);
    assert.match(requests[0]?.url ?? "", /\/issues\/42\/timeline\?per_page=100&page=1$/);
    assert.deepEqual(events.map((event) => event.kind), ["commented", "labeled", "cross-referenced", "referenced"]);
    assert.equal(events[0]?.bodyHtml, "<p>hi</p>");
    assert.equal(events[0]?.actor, "ayse");
    assert.deepEqual(events[2]?.source, { number: 7, title: "Fix", url: "u", isPullRequest: true, state: "merged", repository: "octo/repo" });
    assert.equal(events[3]?.commit, "abcdef1");
    assert.equal(timelineEventFrom({ event: "renamed", rename: { from: "a", to: "b" } })?.rename?.to, "b");
  });

  it("reads an issue's projects, sub-issue progress and parent", async () => {
    const { transport } = fake([
      ok({
        data: {
          node: {
            subIssuesSummary: { total: 3, completed: 1 },
            parent: { number: 1, title: "Epic" },
            projectItems: { nodes: [{ project: { title: "Roadmap", url: "p" }, fieldValueByName: { name: "In progress" } }] },
          },
        },
      }),
    ]);
    assert.deepEqual(await createGitHubClient(repo, "t", transport, "ua").issueProjects("I_42"), {
      projects: [{ title: "Roadmap", url: "p", status: "In progress" }],
      subIssues: { total: 3, completed: 1 },
      parent: { number: 1, title: "Epic" },
    });
  });

  it("turns error answers into typed errors, rate limits with a reset time", () => {
    const limited = errorFromResponse({
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "2000000000" },
      body: '{"message":"API rate limit exceeded"}',
    });
    assert.equal(limited.kind, "rateLimit");
    assert.equal(limited.resetAt?.getTime(), 2_000_000_000_000);
    assert.equal(errorFromResponse({ status: 429, headers: {}, body: "" }).kind, "rateLimit");
    assert.equal(errorFromResponse({ status: 401, headers: {}, body: "" }).kind, "auth");
    assert.equal(errorFromResponse({ status: 403, headers: {}, body: '{"message":"Resource protected by SAML"}' }).kind, "forbidden");
    assert.equal(errorFromResponse({ status: 404, headers: {}, body: "" }).kind, "notFound");
    assert.equal(errorFromResponse({ status: 410, headers: {}, body: '{"message":"Issues are disabled"}' }).kind, "gone");
    assert.equal(errorFromResponse({ status: 502, headers: {}, body: "<html>" }).message, "HTTP 502");
    const validation = errorFromResponse({
      status: 422,
      headers: {},
      body: '{"message":"Validation Failed","errors":[{"field":"assignees","code":"invalid"}]}',
    });
    assert.equal(validation.kind, "validation");
    assert.equal(validation.message, "Validation Failed: assignees invalid");
  });

  it("wraps a failed connection as a network error", async () => {
    const client = createGitHubClient(repo, "t", () => Promise.reject(new Error("ECONNRESET")), "ua");
    await assert.rejects(client.listLabels(), (error: unknown) => error instanceof GitHubApiError && error.kind === "network");
  });

  it("adds the tag as a label only when the repository has it", () => {
    assert.deepEqual(quickLabels(["tech debt"], ["Tech Debt", "api"], "FIXME", ["bug", "fixme"]), ["tech debt", "api", "fixme"]);
    assert.deepEqual(quickLabels([], [], "TODO", ["bug"]), []);
  });

  it("reads board items with field values and iteration dates", () => {
    const item = boardItemFrom({
      id: "PVTI_1",
      type: "ISSUE",
      content: {
        number: 9,
        title: "Fix",
        url: "https://github.com/octo/repo/issues/9",
        state: "OPEN",
        repository: { nameWithOwner: "octo/repo" },
        assignees: { nodes: [{ login: "ayse" }] },
        labels: { nodes: [{ name: "bug", color: "d73a4a" }, {}] },
        milestone: { title: "v1.7" },
      },
      fieldValues: {
        nodes: [
          { field: { name: "Status" }, name: "Done" },
          { field: { name: "Target date" }, date: "2026-12-20" },
          { field: { name: "Points" }, number: 3 },
          { field: { name: "Sprint" }, title: "Sprint 3", startDate: "2026-12-29", duration: 14 },
          { name: "no field" },
        ],
      },
    });
    assert.deepEqual(item, {
      id: "PVTI_1",
      number: 9,
      title: "Fix",
      url: "https://github.com/octo/repo/issues/9",
      state: "open",
      isPullRequest: false,
      repository: "octo/repo",
      assignees: ["ayse"],
      labels: [{ name: "bug", color: "d73a4a" }],
      milestone: "v1.7",
      fields: { Status: "Done", "Target date": "2026-12-20", Points: "3", Sprint: "Sprint 3", "Sprint:start": "2026-12-29", "Sprint:end": "2027-01-11" },
    });
    assert.equal(boardItemFrom({ type: "DRAFT_ISSUE", id: "d", content: { title: "Idea" } })?.state, "draft");
    assert.equal(boardItemFrom({ type: "PULL_REQUEST", id: "p", content: { state: "MERGED" } })?.state, "merged");
    assert.equal(boardItemFrom({ type: "ISSUE" }), undefined);
    assert.deepEqual(boardFieldsFrom([{ name: "Status", dataType: "SINGLE_SELECT", options: [{ name: "Todo" }, { name: "Done" }] }, { name: "Title", dataType: "TITLE" }, {}]), [
      { name: "Status", type: "singleSelect", options: ["Todo", "Done"] },
      { name: "Title", type: "other" },
    ]);
  });

  it("reads a project board page by page", async () => {
    const page = (ids: string[], next?: string): HttpResponse =>
      ok({
        data: {
          repositoryOwner: {
            projectV2: {
              id: "PVT_1",
              title: "Roadmap",
              url: "https://github.com/orgs/octo/projects/1",
              fields: { nodes: [{ name: "Status", dataType: "SINGLE_SELECT", options: [{ name: "Done" }] }] },
              items: { pageInfo: { hasNextPage: next !== undefined, endCursor: next ?? null }, nodes: ids.map((id) => ({ id, type: "ISSUE", content: { number: Number(id), title: id } })) },
            },
          },
        },
      });
    const { requests, transport } = fake([page(["1", "2"], "c1"), page(["3"])]);
    const board = await createGitHubClient(repo, "t", transport, "ua").board("octo", 1);
    assert.equal(board.title, "Roadmap");
    assert.deepEqual(board.fields, [{ name: "Status", type: "singleSelect", options: ["Done"] }]);
    assert.deepEqual(board.items.map((entry) => entry.id), ["1", "2", "3"]);
    assert.equal(board.truncated, false);
    assert.equal(JSON.parse(requests[1]?.body ?? "").variables.after, "c1");
    const missing = fake([ok({ data: { repositoryOwner: { projectV2: null } } })]);
    await assert.rejects(createGitHubClient(repo, "t", missing.transport, "ua").board("octo", 9), (error: unknown) => error instanceof GitHubApiError && error.kind === "notFound");
  });
});
