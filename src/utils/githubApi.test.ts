import assert from "node:assert/strict";
import { describe, it } from "mocha";

import type { GitHubRepo } from "./github";
import {
  apiBase,
  boardItemFrom,
  createGitHubClient,
  errorFromResponse,
  GitHubApiError,
  graphqlUrl,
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

const ok = (body: unknown, headers: Record<string, string> = {}, status = 200): HttpResponse => ({
  status,
  headers,
  body: JSON.stringify(body),
});

describe("github api", () => {
  it("uses api.github.com, or /api/v3 and /api/graphql on GitHub Enterprise", () => {
    assert.equal(apiBase(repo), "https://api.github.com");
    assert.equal(graphqlUrl(repo), "https://api.github.com/graphql");
    const enterprise = { base: "https://git.example.com", owner: "o", name: "r" };
    assert.equal(apiBase(enterprise), "https://git.example.com/api/v3");
    assert.equal(graphqlUrl(enterprise), "https://git.example.com/api/graphql");
  });

  it("creates an issue with the token in the header and returns its number", async () => {
    const { requests, transport } = fake([ok({ id: 11, number: 5, node_id: "I_5", html_url: "https://github.com/octo/repo/issues/5" }, {}, 201)]);
    const client = createGitHubClient(repo, "secret", transport, "TodoForge/test");
    const created = await client.createIssue({ title: "T", body: "B", labels: ["bug"], assignees: [] });
    assert.deepEqual(created, { id: 11, number: 5, nodeId: "I_5", url: "https://github.com/octo/repo/issues/5" });
    const request = requests[0] as HttpRequest;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://api.github.com/repos/octo/repo/issues");
    assert.equal(request.headers.Authorization, "Bearer secret");
    assert.equal(request.headers["X-GitHub-Api-Version"], "2022-11-28");
    assert.deepEqual(JSON.parse(request.body ?? "{}"), { title: "T", body: "B", labels: ["bug"] });
  });

  it("reads open/closed for many issues in one GraphQL request", async () => {
    const { requests, transport } = fake([
      ok({
        data: {
          repository: {
            i3: { __typename: "Issue", number: 3, state: "CLOSED", updatedAt: "2026-12-14T00:00:00Z", id: "I_3", assignees: { nodes: [{ login: "onur" }] } },
            i4: { __typename: "PullRequest" },
          },
        },
      }),
    ]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    const states = await client.issueStates([3, 4, 3]);
    assert.equal(requests.length, 1);
    assert.equal(states.get(3)?.closed, true);
    assert.deepEqual(states.get(3)?.assignees, ["onur"]);
    assert.equal(states.has(4), false);
  });

  it("asks for changes with If-None-Match and treats 304 as nothing new", async () => {
    const { requests, transport } = fake([{ status: 304, headers: {}, body: "" }]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    const changed = await client.changedSince("2026-12-14T00:00:00Z", 'W/"abc"');
    assert.equal(changed.notModified, true);
    assert.equal(requests[0]?.headers["If-None-Match"], 'W/"abc"');
    assert.match(requests[0]?.url ?? "", /since=2026-12-14T00%3A00%3A00Z/);
  });

  it("turns error answers into typed errors, rate limits with a reset time", () => {
    const limited = errorFromResponse({ status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "2000000000" }, body: '{"message":"API rate limit exceeded"}' });
    assert.equal(limited.kind, "rateLimit");
    assert.equal(limited.resetAt?.getTime(), 2_000_000_000_000);
    assert.equal(errorFromResponse({ status: 401, headers: {}, body: "" }).kind, "auth");
    assert.equal(errorFromResponse({ status: 404, headers: {}, body: "" }).kind, "notFound");
    const validation = errorFromResponse({ status: 422, headers: {}, body: '{"message":"Validation Failed","errors":[{"field":"assignees","code":"invalid"}]}' });
    assert.equal(validation.kind, "validation");
    assert.equal(validation.message, "Validation Failed: assignees invalid");
  });

  it("reports a GraphQL scope error as a scope problem", async () => {
    const { transport } = fake([ok({ errors: [{ type: "INSUFFICIENT_SCOPES", message: "needs project" }] })]);
    const client = createGitHubClient(repo, "t", transport, "ua");
    await assert.rejects(client.listProjects("octo"), (error: unknown) => error instanceof GitHubApiError && error.kind === "scope");
  });

  it("wraps a failed connection as a network error", async () => {
    const client = createGitHubClient(repo, "t", () => Promise.reject(new Error("ECONNRESET")), "ua");
    await assert.rejects(client.listLabels(), (error: unknown) => error instanceof GitHubApiError && error.kind === "network");
  });

  it("reads board items with field values and iteration dates", () => {
    const item = boardItemFrom({
      id: "PVTI_1",
      type: "ISSUE",
      content: { number: 9, title: "Fix", url: "u", state: "OPEN", repository: { nameWithOwner: "octo/repo" }, assignees: { nodes: [] }, labels: { nodes: [{ name: "bug", color: "d73a4a" }] } },
      fieldValues: {
        nodes: [
          { field: { name: "Status" }, name: "Done" },
          { field: { name: "Target date" }, date: "2026-12-20" },
          { field: { name: "Sprint" }, title: "Sprint 3", startDate: "2026-12-01", duration: 14 },
        ],
      },
    });
    assert.equal(item?.number, 9);
    assert.deepEqual(item?.fields, { Status: "Done", "Target date": "2026-12-20", Sprint: "Sprint 3", "Sprint:start": "2026-12-01", "Sprint:end": "2026-12-14" });
    assert.equal(boardItemFrom({ type: "ISSUE" }), undefined);
  });

  it("keeps only timeline events the view can show", () => {
    assert.equal(timelineEventFrom({ event: "subscribed" }), undefined);
    const comment = timelineEventFrom({ event: "commented", actor: { login: "onur" }, created_at: "2026-12-14T00:00:00Z", body_html: "<p>x</p>" });
    assert.equal(comment?.kind, "commented");
    assert.equal(comment?.actor, "onur");
  });
});
