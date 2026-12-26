/**
 * A small GitHub REST client for creating issues from TODOs.
 * Pure: the HTTP transport and the token are passed in, so this module has no
 * VS Code or network dependency of its own and is tested with a fake transport.
 * Only used when `todoforge.github.mode` is `api`.
 */

import type { GitHubRepo } from "./github";

export interface HttpRequest {
  method: "GET" | "POST" | "PATCH";
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string | undefined>;
  body: string;
}

export type Transport = (request: HttpRequest) => Promise<HttpResponse>;

export type GitHubErrorKind =
  | "auth"
  /** The sign-in lacks a scope, such as `project`. */
  | "scope"
  | "forbidden"
  | "notFound"
  | "rateLimit"
  | "gone"
  | "validation"
  /** GitHub's GraphQL API answered with an error of its own. */
  | "graphql"
  | "server"
  | "network";

export class GitHubApiError extends Error {
  public readonly kind: GitHubErrorKind;
  public readonly status: number;
  /** When a rate limit resets. */
  public readonly resetAt: Date | undefined;

  public constructor(kind: GitHubErrorKind, message: string, status = 0, resetAt?: Date) {
    super(message);
    this.name = "GitHubApiError";
    this.kind = kind;
    this.status = status;
    this.resetAt = resetAt;
  }
}

export interface CreatedIssue {
  /** Database id, needed later to link a sub-issue. */
  id: number;
  number: number;
  nodeId: string;
  url: string;
}

export interface NewIssue {
  title: string;
  body: string;
  labels?: readonly string[];
  assignees?: readonly string[];
  /** Milestone number, not its title. */
  milestone?: number;
}

export interface Label {
  name: string;
  /** `rrggbb` without `#`. */
  color: string;
  description: string;
}

export interface Milestone {
  number: number;
  title: string;
  open: boolean;
}

export interface ProjectOption {
  id: string;
  name: string;
}

/** A GitHub project (Projects v2) and the fields TodoForge can fill. */
export interface ProjectInfo {
  id: string;
  title: string;
  status?: { id: string; options: ProjectOption[] };
  priority?: { id: string; options: ProjectOption[] };
  /** A date field for the due date, such as "Due date", "Deadline" or "Target date". */
  due?: { id: string; name: string };
}

export interface ProjectSummary {
  number: number;
  title: string;
}

/** What issue sync needs to know about an issue. */
export interface RemoteIssue {
  number: number;
  closed: boolean;
  updatedAt: string;
  /** Logins, first one first. */
  assignees: string[];
  /** The due date from the project's date field, when a project was asked for. */
  due?: string;
  /** The issue's item in that project, needed to change the due date. */
  itemId?: string;
}

/** A project and the name of its due date field, for `issueStates`. */
export interface ProjectDueField {
  id: string;
  dueField?: string;
}

export interface ChangedIssues {
  /** GitHub answered 304: nothing changed since the last ask with this ETag. */
  notModified: boolean;
  etag?: string;
  issues: RemoteIssue[];
}

export interface IssueLabel {
  name: string;
  /** `rrggbb` without `#`. */
  color: string;
}

/** An issue as the issue view shows it. */
export interface IssueDetail {
  number: number;
  nodeId: string;
  title: string;
  /** The description as written, in Markdown, for editing. */
  body: string;
  /** HTML that GitHub rendered and sanitized. */
  bodyHtml: string;
  state: "open" | "closed";
  /** `completed`, `not_planned` or `reopened`, when GitHub says. */
  stateReason?: string;
  url: string;
  author: string;
  createdAt: string;
  labels: IssueLabel[];
  assignees: string[];
  milestone?: string;
  milestoneNumber?: number;
  comments: number;
  isPullRequest: boolean;
}

/** One card of a project board: an issue, a pull request or a draft. */
export interface BoardItem {
  id: string;
  number?: number;
  title: string;
  url: string;
  state: "open" | "closed" | "draft" | "merged";
  isPullRequest: boolean;
  /** `owner/name`; empty for a draft. */
  repository: string;
  assignees: string[];
  labels: IssueLabel[];
  milestone?: string;
  /** Project field values by field name: single select, text, number, date and iteration. */
  fields: Record<string, string>;
}

export interface BoardField {
  name: string;
  type: "singleSelect" | "date" | "iteration" | "text" | "number" | "other";
  /** Options of a single-select field, in the project's order. */
  options?: string[];
}

export interface Board {
  title: string;
  url: string;
  fields: BoardField[];
  items: BoardItem[];
  /** True when the project has more items than were read. */
  truncated: boolean;
}

/** A change to an issue. Only the fields given are sent; `milestone: null` removes it. */
export interface IssuePatch {
  title?: string;
  body?: string;
  state?: "open" | "closed";
  stateReason?: "completed" | "not_planned" | "reopened";
  labels?: readonly string[];
  assignees?: readonly string[];
  milestone?: number | null;
}

/** The request body GitHub expects for a patch, with its own field names. */
export const issuePatchPayload = (patch: IssuePatch): Record<string, unknown> => {
  const payload: Record<string, unknown> = {};
  if (patch.title !== undefined) {
    payload.title = patch.title;
  }
  if (patch.body !== undefined) {
    payload.body = patch.body;
  }
  if (patch.state !== undefined) {
    payload.state = patch.state;
    payload.state_reason = patch.stateReason ?? (patch.state === "closed" ? "completed" : "reopened");
  }
  if (patch.labels !== undefined) {
    payload.labels = [...patch.labels];
  }
  if (patch.assignees !== undefined) {
    payload.assignees = [...patch.assignees];
  }
  if (patch.milestone !== undefined) {
    payload.milestone = patch.milestone;
  }
  return payload;
};

export type TimelineKind =
  | "commented"
  | "labeled"
  | "unlabeled"
  | "closed"
  | "reopened"
  | "assigned"
  | "unassigned"
  | "milestoned"
  | "demilestoned"
  | "renamed"
  | "referenced"
  | "cross-referenced";

export interface TimelineEvent {
  kind: TimelineKind;
  actor: string;
  createdAt: string;
  /** A comment's HTML, rendered and sanitized by GitHub. */
  bodyHtml?: string;
  label?: IssueLabel;
  assignee?: string;
  milestone?: string;
  rename?: { from: string; to: string };
  /** Short commit id for `referenced`. */
  commit?: string;
  /** The issue or pull request that mentions this one, for `cross-referenced`. */
  source?: { number: number; title: string; url: string; isPullRequest: boolean; state: string; repository: string };
}

/** The issue's projects (with their Status), sub-issue progress and parent. */
export interface IssueProjectInfo {
  projects: { title: string; url: string; status?: string }[];
  subIssues?: { total: number; completed: number };
  parent?: { number: number; title: string };
}

export interface GitHubClient {
  createIssue(issue: NewIssue): Promise<CreatedIssue>;
  listLabels(): Promise<Label[]>;
  /** Open and closed milestones. */
  listMilestones(): Promise<Milestone[]>;
  /** Logins that can be assigned to issues in the repository. */
  listAssignees(): Promise<string[]>;
  /** Makes an issue a sub-issue of another; `childId` is the database id, not the number. */
  addSubIssue(parentNumber: number, childId: number): Promise<void>;
  /** A user's or organization's project by its number, with its Status, Priority and due date fields. */
  findProject(owner: string, number: number): Promise<ProjectInfo>;
  /** Open projects of a user or organization, most recently updated first. */
  listProjects(owner: string): Promise<ProjectSummary[]>;
  /** Adds an issue (by node id) to a project and returns the project item id. */
  addToProject(projectId: string, contentId: string): Promise<string>;
  setOption(projectId: string, itemId: string, fieldId: string, optionId: string): Promise<void>;
  setDate(projectId: string, itemId: string, fieldId: string, date: string): Promise<void>;
  /**
   * Open/closed and assignees for many issues, 50 per request, plus the due
   * date when a project is given. Numbers that are pull requests or missing are left out.
   */
  issueStates(numbers: readonly number[], project?: ProjectDueField): Promise<Map<number, RemoteIssue>>;
  /** Issues updated since `since`; with the last ETag an unchanged answer is a cheap 304. Pull requests are left out. */
  changedSince(since: string, etag?: string): Promise<ChangedIssues>;
  /** Closes (as completed) or reopens an issue. */
  setIssueState(number: number, closed: boolean): Promise<void>;
  /** Replaces the issue's assignees; an empty list unassigns everyone. */
  setAssignees(number: number, logins: readonly string[]): Promise<void>;
  /** The issue with its body rendered as HTML. */
  getIssue(number: number): Promise<IssueDetail>;
  /** Changes the issue and returns it as GitHub now has it. */
  updateIssue(number: number, patch: IssuePatch): Promise<IssueDetail>;
  addComment(number: number, body: string): Promise<void>;
  /** Comments and the events the issue view shows, oldest first; up to three pages. */
  timeline(number: number): Promise<TimelineEvent[]>;
  /** Projects, sub-issue progress and parent. Needs the `project` scope for projects. */
  issueProjects(nodeId: string): Promise<IssueProjectInfo>;
  clearDate(projectId: string, itemId: string, fieldId: string): Promise<void>;
  /** A project's fields and items, up to 500 items. Needs the `project` scope. */
  board(owner: string, number: number): Promise<Board>;
}

export const GITHUB_COM = "https://github.com";

export const apiBase = (repo: GitHubRepo): string =>
  repo.base === GITHUB_COM ? "https://api.github.com" : `${repo.base}/api/v3`;

export const graphqlUrl = (repo: GitHubRepo): string =>
  repo.base === GITHUB_COM ? "https://api.github.com/graphql" : `${repo.base}/api/graphql`;

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const parseJson = (text: string): unknown => {
  if (!text) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** GitHub's own error text, with the field errors of a 422 appended. */
const githubMessage = (body: unknown): string => {
  const record = asRecord(body);
  const message = typeof record.message === "string" ? record.message : "";
  const errors = Array.isArray(record.errors) ? record.errors : [];
  const details = errors
    .map((item) => {
      const error = asRecord(item);
      if (typeof error.message === "string") {
        return error.message;
      }
      const field = typeof error.field === "string" ? error.field : "";
      const code = typeof error.code === "string" ? error.code : "";
      return [field, code].filter(Boolean).join(" ");
    })
    .filter(Boolean);
  return [message, ...details].filter(Boolean).join(": ");
};

/** Turns an HTTP error answer into a typed error. */
export const errorFromResponse = (response: HttpResponse): GitHubApiError => {
  const text = githubMessage(parseJson(response.body)) || `HTTP ${response.status}`;
  const remaining = response.headers["x-ratelimit-remaining"];
  const reset = Number(response.headers["x-ratelimit-reset"]);
  const retryAfter = Number(response.headers["retry-after"]);
  const limited = response.status === 429 || (response.status === 403 && (remaining === "0" || /rate limit/i.test(text)));
  if (limited) {
    let resetAt: Date | undefined;
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      resetAt = new Date(Date.now() + retryAfter * 1000);
    } else if (Number.isFinite(reset) && reset > 0) {
      resetAt = new Date(reset * 1000);
    }
    return new GitHubApiError("rateLimit", text, response.status, resetAt);
  }
  switch (response.status) {
    case 401:
      return new GitHubApiError("auth", text, 401);
    case 403:
      return new GitHubApiError("forbidden", text, 403);
    case 404:
      return new GitHubApiError("notFound", text, 404);
    case 410:
      return new GitHubApiError("gone", text, 410);
    case 422:
      return new GitHubApiError("validation", text, 422);
    default:
      return new GitHubApiError("server", text, response.status);
  }
};

const encode = (value: string): string => encodeURIComponent(value);

const loginsOf = (nodes: unknown): string[] =>
  (Array.isArray(nodes) ? nodes : []).map(asRecord).flatMap((node) => (typeof node.login === "string" ? [node.login] : []));

/** `octo-org/5` → owner and number; undefined for anything else. */
export const parseProject = (value: string): { owner: string; number: number } | undefined => {
  const found = /^([^/\s]+)\/(\d+)$/.exec(value.trim());
  const number = Number(found?.[2]);
  return found && number > 0 ? { owner: found[1] ?? "", number } : undefined;
};

const PROJECT_FIELDS = `
  id title
  fields(first: 50) {
    nodes {
      ... on ProjectV2SingleSelectField { id name options { id name } }
      ... on ProjectV2Field { id name dataType }
    }
  }`;

const DUE_FIELD = /due|deadline|target/i;

/** The project's Status and Priority fields and a date field for the due date, if it has them. */
export const projectInfoFrom = (node: unknown): ProjectInfo | undefined => {
  const project = asRecord(node);
  if (typeof project.id !== "string") {
    return undefined;
  }
  const info: ProjectInfo = { id: project.id, title: typeof project.title === "string" ? project.title : "" };
  const fields = asRecord(project.fields).nodes;
  for (const field of (Array.isArray(fields) ? fields : []).map(asRecord)) {
    if (typeof field.id !== "string" || typeof field.name !== "string") {
      continue;
    }
    const options = Array.isArray(field.options)
      ? field.options
          .map(asRecord)
          .flatMap((option) => (typeof option.id === "string" && typeof option.name === "string" ? [{ id: option.id, name: option.name }] : []))
      : undefined;
    const name = field.name.toLowerCase();
    if (options && name === "status") {
      info.status = { id: field.id, options };
    } else if (options && name === "priority") {
      info.priority = { id: field.id, options };
    } else if (field.dataType === "DATE" && !info.due && DUE_FIELD.test(field.name)) {
      info.due = { id: field.id, name: field.name };
    }
  }
  return info;
};

/** Label, milestone and assignee lists are short; five pages of 100 is plenty and keeps a bad answer from looping. */
const MAX_PAGES = 5;

export const createGitHubClient = (repo: GitHubRepo, token: string, transport: Transport, userAgent: string): GitHubClient => {
  /** `extra` adds headers; with `If-None-Match`, a 304 answer is returned instead of thrown. */
  const send = async (method: HttpRequest["method"], url: string, payload?: unknown, extra: Record<string, string> = {}): Promise<HttpResponse> => {
    let response: HttpResponse;
    try {
      response = await transport({
        method,
        url,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": userAgent,
          "X-GitHub-Api-Version": "2022-11-28",
          ...extra,
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    } catch (error) {
      throw new GitHubApiError("network", error instanceof Error ? error.message : String(error));
    }
    if (response.status === 304 && extra["If-None-Match"]) {
      return response;
    }
    if (response.status < 200 || response.status >= 300) {
      throw errorFromResponse(response);
    }
    return response;
  };

  const rest = (path: string): string => `${apiBase(repo)}/repos/${encode(repo.owner)}/${encode(repo.name)}${path}`;

  /** GraphQL errors come in a 200 answer; they become typed errors here. */
  const graphql = async (query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const response = await send("POST", graphqlUrl(repo), { query, variables });
    const body = asRecord(parseJson(response.body));
    const errors = Array.isArray(body.errors) ? body.errors.map(asRecord) : [];
    if (errors.length > 0) {
      const message = errors.map((error) => (typeof error.message === "string" ? error.message : "")).filter(Boolean).join("; ");
      const types = errors.map((error) => error.type);
      if (types.includes("INSUFFICIENT_SCOPES")) {
        throw new GitHubApiError("scope", message);
      }
      if (types.includes("NOT_FOUND")) {
        throw new GitHubApiError("notFound", message);
      }
      if (types.includes("FORBIDDEN")) {
        throw new GitHubApiError("forbidden", message);
      }
      throw new GitHubApiError("graphql", message || "GitHub answered with a GraphQL error.");
    }
    return asRecord(body.data);
  };

  const setField = async (projectId: string, itemId: string, fieldId: string, value: Record<string, string>): Promise<void> => {
    await graphql(
      `mutation($project: ID!, $item: ID!, $field: ID!, $value: ProjectV2FieldValue!) {
        updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: $value }) { clientMutationId }
      }`,
      { project: projectId, item: itemId, field: fieldId, value },
    );
  };

  /** Every page of a list, up to `pages`. */
  const listAll = async (path: string, pages = MAX_PAGES, extra: Record<string, string> = {}): Promise<Record<string, unknown>[]> => {
    const all: Record<string, unknown>[] = [];
    const join = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= pages; page += 1) {
      const response = await send("GET", rest(`${path}${join}per_page=100&page=${page}`), undefined, extra);
      const items = parseJson(response.body);
      if (!Array.isArray(items)) {
        break;
      }
      all.push(...items.map(asRecord));
      if (items.length < 100) {
        break;
      }
    }
    return all;
  };

  return {
    createIssue: async (issue) => {
      const payload: Record<string, unknown> = { title: issue.title, body: issue.body };
      if (issue.labels && issue.labels.length > 0) {
        payload.labels = [...issue.labels];
      }
      if (issue.assignees && issue.assignees.length > 0) {
        payload.assignees = [...issue.assignees];
      }
      if (issue.milestone !== undefined) {
        payload.milestone = issue.milestone;
      }
      const response = await send("POST", rest("/issues"), payload);
      const created = asRecord(parseJson(response.body));
      if (typeof created.number !== "number" || typeof created.id !== "number") {
        throw new GitHubApiError("server", "GitHub did not return the new issue number.", response.status);
      }
      return {
        id: created.id,
        number: created.number,
        nodeId: typeof created.node_id === "string" ? created.node_id : "",
        url: typeof created.html_url === "string" ? created.html_url : "",
      };
    },
    listLabels: async () =>
      (await listAll("/labels"))
        .filter((item) => typeof item.name === "string")
        .map((item) => ({
          name: item.name as string,
          color: typeof item.color === "string" ? item.color : "",
          description: typeof item.description === "string" ? item.description : "",
        })),
    listMilestones: async () =>
      (await listAll("/milestones?state=all"))
        .filter((item) => typeof item.number === "number" && typeof item.title === "string")
        .map((item) => ({ number: item.number as number, title: item.title as string, open: item.state !== "closed" })),
    listAssignees: async () =>
      (await listAll("/assignees")).flatMap((item) => (typeof item.login === "string" ? [item.login] : [])),
    addSubIssue: async (parentNumber, childId) => {
      await send("POST", rest(`/issues/${parentNumber}/sub_issues`), { sub_issue_id: childId });
    },
    findProject: async (owner, number) => {
      const data = await graphql(
        `query($login: String!, $number: Int!) {
          repositoryOwner(login: $login) {
            ... on ProjectV2Owner { projectV2(number: $number) { ${PROJECT_FIELDS} } }
          }
        }`,
        { login: owner, number },
      );
      const info = projectInfoFrom(asRecord(data.repositoryOwner).projectV2);
      if (!info) {
        throw new GitHubApiError("notFound", `Project ${owner}/${number} was not found.`);
      }
      return info;
    },
    listProjects: async (owner) => {
      const data = await graphql(
        `query($login: String!) {
          repositoryOwner(login: $login) {
            ... on ProjectV2Owner {
              projectsV2(first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number title closed } }
            }
          }
        }`,
        { login: owner },
      );
      const nodes = asRecord(asRecord(data.repositoryOwner).projectsV2).nodes;
      return (Array.isArray(nodes) ? nodes : [])
        .map(asRecord)
        .flatMap((node) =>
          node.closed !== true && typeof node.number === "number" && typeof node.title === "string" ? [{ number: node.number, title: node.title }] : [],
        );
    },
    addToProject: async (projectId, contentId) => {
      const data = await graphql(
        `mutation($project: ID!, $content: ID!) {
          addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
        }`,
        { project: projectId, content: contentId },
      );
      const id = asRecord(asRecord(data.addProjectV2ItemById).item).id;
      if (typeof id !== "string") {
        throw new GitHubApiError("graphql", "GitHub did not add the issue to the project.");
      }
      return id;
    },
    issueStates: async (numbers, project) => {
      const result = new Map<number, RemoteIssue>();
      const unique = [...new Set(numbers)].filter((value) => Number.isInteger(value) && value > 0);
      const due = project?.dueField;
      const projectPart = project
        ? `projectItems(first: 20) { nodes { id project { id } ${due ? "fieldValueByName(name: $due) { ... on ProjectV2ItemFieldDateValue { date } }" : ""} } }`
        : "";
      for (let start = 0; start < unique.length; start += 50) {
        const chunk = unique.slice(start, start + 50);
        const fields = chunk
          .map(
            (value) =>
              `i${value}: issueOrPullRequest(number: ${value}) { __typename ... on Issue { number state updatedAt assignees(first: 10) { nodes { login } } ${projectPart} } }`,
          )
          .join("\n");
        const data = await graphql(
          `query($owner: String!, $name: String!${due ? ", $due: String!" : ""}) { repository(owner: $owner, name: $name) { ${fields} } }`,
          due ? { owner: repo.owner, name: repo.name, due } : { owner: repo.owner, name: repo.name },
        );
        const repository = asRecord(data.repository);
        for (const value of chunk) {
          const node = asRecord(repository[`i${value}`]);
          if (node.__typename !== "Issue" || typeof node.number !== "number") {
            continue;
          }
          const issue: RemoteIssue = {
            number: node.number,
            closed: node.state === "CLOSED",
            updatedAt: typeof node.updatedAt === "string" ? node.updatedAt : "",
            assignees: loginsOf(asRecord(node.assignees).nodes),
          };
          if (project) {
            const items = asRecord(node.projectItems).nodes;
            const item = (Array.isArray(items) ? items : []).map(asRecord).find((entry) => asRecord(entry.project).id === project.id);
            if (item && typeof item.id === "string") {
              issue.itemId = item.id;
              const date = asRecord(item.fieldValueByName).date;
              issue.due = typeof date === "string" ? date.slice(0, 10) : undefined;
            }
          }
          result.set(value, issue);
        }
      }
      return result;
    },
    changedSince: async (since, etag) => {
      const url = rest(`/issues?state=all&sort=updated&direction=desc&per_page=100&since=${encode(since)}`);
      const response = await send("GET", url, undefined, etag ? { "If-None-Match": etag } : {});
      if (response.status === 304) {
        return { notModified: true, etag, issues: [] };
      }
      const items = parseJson(response.body);
      const issues = (Array.isArray(items) ? items : [])
        .map(asRecord)
        .flatMap((item) =>
          item.pull_request === undefined && typeof item.number === "number"
            ? [
                {
                  number: item.number,
                  closed: item.state === "closed",
                  updatedAt: typeof item.updated_at === "string" ? item.updated_at : "",
                  assignees: loginsOf(item.assignees),
                },
              ]
            : [],
        );
      return { notModified: false, etag: response.headers.etag, issues };
    },
    setIssueState: async (number, closed) => {
      await send("PATCH", rest(`/issues/${number}`), closed ? { state: "closed", state_reason: "completed" } : { state: "open", state_reason: "reopened" });
    },
    getIssue: async (number) => {
      const response = await send("GET", rest(`/issues/${number}`), undefined, { Accept: FULL_JSON });
      return issueDetailFrom(parseJson(response.body));
    },
    updateIssue: async (number, patch) => {
      const response = await send("PATCH", rest(`/issues/${number}`), issuePatchPayload(patch), { Accept: FULL_JSON });
      return issueDetailFrom(parseJson(response.body));
    },
    addComment: async (number, body) => {
      await send("POST", rest(`/issues/${number}/comments`), { body });
    },
    timeline: async (number) =>
      (await listAll(`/issues/${number}/timeline`, 3, { Accept: FULL_JSON })).flatMap((item) => {
        const event = timelineEventFrom(item);
        return event ? [event] : [];
      }),
    issueProjects: async (nodeId) => {
      const data = await graphql(
        `query($id: ID!) {
          node(id: $id) {
            ... on Issue {
              subIssuesSummary { total completed }
              parent { number title }
              projectItems(first: 10) {
                nodes {
                  project { title url }
                  fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
                }
              }
            }
          }
        }`,
        { id: nodeId },
      );
      const node = asRecord(data.node);
      const items = asRecord(node.projectItems).nodes;
      const summary = asRecord(node.subIssuesSummary);
      const parent = asRecord(node.parent);
      return {
        projects: (Array.isArray(items) ? items : []).map(asRecord).map((item) => {
          const project = asRecord(item.project);
          const status = asRecord(item.fieldValueByName).name;
          return { title: text(project.title), url: text(project.url), status: typeof status === "string" ? status : undefined };
        }),
        subIssues:
          typeof summary.total === "number" && summary.total > 0
            ? { total: summary.total, completed: typeof summary.completed === "number" ? summary.completed : 0 }
            : undefined,
        parent: typeof parent.number === "number" ? { number: parent.number, title: text(parent.title) } : undefined,
      };
    },
    setAssignees: async (number, logins) => {
      await send("PATCH", rest(`/issues/${number}`), { assignees: [...logins] });
    },
    clearDate: async (projectId, itemId, fieldId) => {
      await graphql(
        `mutation($project: ID!, $item: ID!, $field: ID!) {
          clearProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field }) { clientMutationId }
        }`,
        { project: projectId, item: itemId, field: fieldId },
      );
    },
    setOption: (projectId, itemId, fieldId, optionId) => setField(projectId, itemId, fieldId, { singleSelectOptionId: optionId }),
    setDate: (projectId, itemId, fieldId, date) => setField(projectId, itemId, fieldId, { date }),
    board: async (owner, number) => {
      const items: BoardItem[] = [];
      let info: { title: string; url: string; fields: BoardField[] } | undefined;
      let cursor: string | null = null;
      let truncated = false;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const data = await graphql(BOARD_QUERY, { login: owner, number, after: cursor });
        const project = asRecord(asRecord(data.repositoryOwner).projectV2);
        if (typeof project.id !== "string") {
          throw new GitHubApiError("notFound", `Project ${owner}/${number} was not found.`);
        }
        info ??= { title: text(project.title), url: text(project.url), fields: boardFieldsFrom(asRecord(project.fields).nodes) };
        const connection = asRecord(project.items);
        for (const node of Array.isArray(connection.nodes) ? connection.nodes : []) {
          const item = boardItemFrom(node);
          if (item) {
            items.push(item);
          }
        }
        const pageInfo = asRecord(connection.pageInfo);
        if (pageInfo.hasNextPage !== true || typeof pageInfo.endCursor !== "string") {
          break;
        }
        cursor = pageInfo.endCursor;
        truncated = page === MAX_PAGES - 1;
      }
      return { ...(info ?? { title: "", url: "", fields: [] }), items, truncated };
    },
  };
};

const BOARD_CONTENT = "number title url state repository { nameWithOwner } assignees(first: 5) { nodes { login } } labels(first: 10) { nodes { name color } } milestone { title }";

const BOARD_QUERY = `query($login: String!, $number: Int!, $after: String) {
  repositoryOwner(login: $login) {
    ... on ProjectV2Owner {
      projectV2(number: $number) {
        id title url
        fields(first: 50) {
          nodes {
            ... on ProjectV2SingleSelectField { name dataType options { name } }
            ... on ProjectV2IterationField { name dataType }
            ... on ProjectV2Field { name dataType }
          }
        }
        items(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id type
            content {
              ... on Issue { ${BOARD_CONTENT} }
              ... on PullRequest { ${BOARD_CONTENT} }
              ... on DraftIssue { title }
            }
            fieldValues(first: 30) {
              nodes {
                ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } }
                ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { name } } }
                ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { name } } }
                ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { name } } }
                ... on ProjectV2ItemFieldIterationValue { title startDate duration field { ... on ProjectV2FieldCommon { name } } }
              }
            }
          }
        }
      }
    }
  }
}`;

const FIELD_TYPES: Record<string, BoardField["type"]> = {
  SINGLE_SELECT: "singleSelect",
  DATE: "date",
  ITERATION: "iteration",
  TEXT: "text",
  NUMBER: "number",
};

export const boardFieldsFrom = (nodes: unknown): BoardField[] =>
  (Array.isArray(nodes) ? nodes : [])
    .map(asRecord)
    .filter((node) => typeof node.name === "string")
    .map((node) => {
      const field: BoardField = { name: text(node.name), type: FIELD_TYPES[text(node.dataType)] ?? "other" };
      if (Array.isArray(node.options)) {
        field.options = node.options.map((option) => text(asRecord(option).name)).filter(Boolean);
      }
      return field;
    });

const addDays = (iso: string, days: number): string => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** One project item; an iteration also gives `Name:start` and `Name:end` dates for the timeline. */
export const boardItemFrom = (value: unknown): BoardItem | undefined => {
  const node = asRecord(value);
  if (typeof node.id !== "string") {
    return undefined;
  }
  const content = asRecord(node.content);
  const type = text(node.type);
  const fields: Record<string, string> = {};
  const values = asRecord(node.fieldValues).nodes;
  for (const entry of (Array.isArray(values) ? values : []).map(asRecord)) {
    const name = text(asRecord(entry.field).name);
    if (!name) {
      continue;
    }
    if (typeof entry.name === "string") {
      fields[name] = entry.name;
    } else if (typeof entry.date === "string") {
      fields[name] = entry.date.slice(0, 10);
    } else if (typeof entry.text === "string") {
      fields[name] = entry.text;
    } else if (typeof entry.number === "number") {
      fields[name] = String(entry.number);
    } else if (typeof entry.title === "string") {
      fields[name] = entry.title;
      if (typeof entry.startDate === "string" && typeof entry.duration === "number") {
        const start = entry.startDate.slice(0, 10);
        fields[`${name}:start`] = start;
        fields[`${name}:end`] = addDays(start, Math.max(0, entry.duration - 1));
      }
    }
  }
  const rawState = text(content.state).toLowerCase();
  const labels = asRecord(content.labels).nodes;
  return {
    id: node.id,
    number: typeof content.number === "number" ? content.number : undefined,
    title: text(content.title),
    url: text(content.url),
    state: type === "DRAFT_ISSUE" ? "draft" : rawState === "merged" ? "merged" : rawState === "closed" ? "closed" : "open",
    isPullRequest: type === "PULL_REQUEST",
    repository: text(asRecord(content.repository).nameWithOwner),
    assignees: loginsOf(asRecord(content.assignees).nodes),
    labels: (Array.isArray(labels) ? labels : []).flatMap((label) => {
      const found = labelOf(label);
      return found ? [found] : [];
    }),
    milestone: text(asRecord(content.milestone).title) || undefined,
    fields,
  };
};

/** Case-insensitive lookup that returns the name as GitHub spells it. */
export const findByName = (names: readonly string[], wanted: string): string | undefined => {
  const key = wanted.trim().toLowerCase();
  return names.find((name) => name.toLowerCase() === key);
};

/**
 * Labels for a quick issue: the configured labels and the TODO's own
 * `#labels` always, the tag only when the repository already has a label with
 * that name. Duplicates (any case) are dropped.
 */
export const quickLabels = (
  configured: readonly string[],
  todoLabels: readonly string[],
  tag: string,
  existing: readonly string[],
): string[] => {
  const result: string[] = [];
  const add = (label: string): void => {
    const name = label.trim();
    if (name && !result.some((item) => item.toLowerCase() === name.toLowerCase())) {
      result.push(name);
    }
  };
  configured.forEach(add);
  todoLabels.forEach(add);
  const tagLabel = tag ? findByName(existing, tag) : undefined;
  if (tagLabel) {
    add(tagLabel);
  }
  return result;
};

/** Asks GitHub for both the Markdown and its rendered, sanitized HTML. */
const FULL_JSON = "application/vnd.github.full+json";

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const labelOf = (value: unknown): IssueLabel | undefined => {
  const label = asRecord(value);
  return typeof label.name === "string" ? { name: label.name, color: text(label.color) } : undefined;
};

export const issueDetailFrom = (value: unknown): IssueDetail => {
  const issue = asRecord(value);
  if (typeof issue.number !== "number") {
    throw new GitHubApiError("server", "GitHub did not return the issue.");
  }
  const milestone = asRecord(issue.milestone);
  return {
    number: issue.number,
    nodeId: text(issue.node_id),
    title: text(issue.title),
    body: text(issue.body),
    bodyHtml: text(issue.body_html),
    state: issue.state === "closed" ? "closed" : "open",
    stateReason: typeof issue.state_reason === "string" ? issue.state_reason : undefined,
    url: text(issue.html_url),
    author: text(asRecord(issue.user).login),
    createdAt: text(issue.created_at),
    labels: (Array.isArray(issue.labels) ? issue.labels : []).flatMap((item) => {
      const label = labelOf(item);
      return label ? [label] : [];
    }),
    assignees: loginsOf(issue.assignees),
    milestone: typeof milestone.title === "string" ? milestone.title : undefined,
    milestoneNumber: typeof milestone.number === "number" ? milestone.number : undefined,
    comments: typeof issue.comments === "number" ? issue.comments : 0,
    isPullRequest: issue.pull_request !== undefined,
  };
};

const TIMELINE_KINDS = new Set<string>([
  "commented",
  "labeled",
  "unlabeled",
  "closed",
  "reopened",
  "assigned",
  "unassigned",
  "milestoned",
  "demilestoned",
  "renamed",
  "referenced",
  "cross-referenced",
]);

/** One timeline entry; undefined for events the view does not show. */
export const timelineEventFrom = (value: Record<string, unknown>): TimelineEvent | undefined => {
  const kind = text(value.event);
  if (!TIMELINE_KINDS.has(kind)) {
    return undefined;
  }
  const event: TimelineEvent = {
    kind: kind as TimelineKind,
    actor: text(asRecord(value.actor).login) || text(asRecord(value.user).login),
    createdAt: text(value.created_at) || text(value.updated_at),
  };
  switch (kind) {
    case "commented":
      event.bodyHtml = text(value.body_html);
      break;
    case "labeled":
    case "unlabeled":
      event.label = labelOf(value.label);
      break;
    case "assigned":
    case "unassigned":
      event.assignee = text(asRecord(value.assignee).login);
      break;
    case "milestoned":
    case "demilestoned":
      event.milestone = text(asRecord(value.milestone).title);
      break;
    case "renamed": {
      const rename = asRecord(value.rename);
      event.rename = { from: text(rename.from), to: text(rename.to) };
      break;
    }
    case "referenced":
      event.commit = text(value.commit_id).slice(0, 7);
      break;
    case "cross-referenced": {
      const issue = asRecord(asRecord(value.source).issue);
      if (typeof issue.number === "number") {
        event.source = {
          number: issue.number,
          title: text(issue.title),
          url: text(issue.html_url),
          isPullRequest: issue.pull_request !== undefined,
          state: typeof asRecord(issue.pull_request).merged_at === "string" ? "merged" : text(issue.state),
          repository: text(asRecord(issue.repository).full_name),
        };
      }
      break;
    }
  }
  return event;
};
