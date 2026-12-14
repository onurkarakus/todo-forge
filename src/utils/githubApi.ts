/**
 * A small GitHub REST and GraphQL client for creating issues from TODOs.
 * Pure: the HTTP transport and the token are passed in, so this module has no
 * VS Code or network dependency of its own and is tested with a fake transport.
 * Only used when `todoforge.github.mode` is `api`.
 */

import type { GitHubRepo } from "./github";

export interface HttpRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE";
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
  | "scope"
  | "forbidden"
  | "notFound"
  | "rateLimit"
  | "gone"
  | "validation"
  | "server"
  | "network"
  | "graphql";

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
  /** Database id, needed to link a sub-issue. */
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
}

export interface ProjectOption {
  id: string;
  name: string;
}

export interface ProjectInfo {
  id: string;
  title: string;
  status?: { id: string; options: ProjectOption[] };
  priority?: { id: string; options: ProjectOption[] };
  due?: { id: string; name: string };
}

export interface ProjectSummary {
  number: number;
  title: string;
}

/** What issue sync compares: open or closed, the first assignee and the project due date. */
export interface RemoteIssue {
  number: number;
  closed: boolean;
  assignees: string[];
  updatedAt: string;
  /** Due date from the project's date field, when a project and field were asked for. */
  due?: string;
  /** The issue's item in that project, needed to change the due date. */
  itemId?: string;
  nodeId?: string;
}

export interface ChangedIssues {
  notModified: boolean;
  etag?: string;
  issues: RemoteIssue[];
}

export interface IssueLabel {
  name: string;
  color: string;
}

export interface IssueDetail {
  id: number;
  nodeId: string;
  number: number;
  title: string;
  body: string;
  /** HTML that GitHub rendered and sanitized. */
  bodyHtml: string;
  state: "open" | "closed";
  stateReason?: string;
  url: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  labels: IssueLabel[];
  assignees: string[];
  milestone?: Milestone;
  comments: number;
  isPullRequest: boolean;
}

export interface IssuePatch {
  title?: string;
  body?: string;
  state?: "open" | "closed";
  stateReason?: "completed" | "not_planned" | "reopened";
  labels?: string[];
  assignees?: string[];
  milestone?: number | null;
}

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
  bodyHtml?: string;
  label?: IssueLabel;
  assignee?: string;
  milestone?: string;
  rename?: { from: string; to: string };
  /** The issue or pull request that mentions this one. */
  source?: { number: number; title: string; url: string; isPullRequest: boolean; state: string; repository: string };
  commit?: string;
}

export interface IssueProjectInfo {
  projects: { title: string; url: string; status?: string }[];
  subIssues?: { total: number; completed: number };
  parent?: { number: number; title: string };
}

export interface BoardItem {
  id: string;
  number?: number;
  title: string;
  url: string;
  state: "open" | "closed" | "draft" | "merged";
  isPullRequest: boolean;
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
  const body = parseJson(response.body);
  const text = githubMessage(body) || `HTTP ${response.status}`;
  const remaining = response.headers["x-ratelimit-remaining"];
  const reset = Number(response.headers["x-ratelimit-reset"]);
  const retryAfter = Number(response.headers["retry-after"]);
  const limited =
    response.status === 429 ||
    ((response.status === 403 || response.status === 429) && (remaining === "0" || /rate limit/i.test(text)));
  if (limited) {
    const resetAt = Number.isFinite(retryAfter) && retryAfter > 0
      ? new Date(Date.now() + retryAfter * 1000)
      : Number.isFinite(reset) && reset > 0
        ? new Date(reset * 1000)
        : undefined;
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

export interface GitHubClient {
  createIssue(issue: NewIssue): Promise<CreatedIssue>;
  addSubIssue(parentNumber: number, childId: number): Promise<void>;
  listLabels(): Promise<Label[]>;
  listMilestones(): Promise<Milestone[]>;
  listAssignees(): Promise<string[]>;
  findProject(owner: string, number: number): Promise<ProjectInfo>;
  listProjects(owner: string): Promise<ProjectSummary[]>;
  addToProject(projectId: string, contentId: string): Promise<string>;
  setStatus(projectId: string, itemId: string, fieldId: string, optionId: string): Promise<void>;
  setDate(projectId: string, itemId: string, fieldId: string, date: string): Promise<void>;
  clearDate(projectId: string, itemId: string, fieldId: string): Promise<void>;
  /** Open/closed, assignees and (with a project) the due date of many issues in one request per 50. */
  issueStates(numbers: readonly number[], project?: { id: string; dueField?: string }): Promise<Map<number, RemoteIssue>>;
  /** Issues updated since `since`, with ETag so an unchanged answer costs nothing. Pull requests are left out. */
  changedSince(since: string, etag?: string): Promise<ChangedIssues>;
  getIssue(number: number): Promise<IssueDetail>;
  updateIssue(number: number, patch: IssuePatch): Promise<IssueDetail>;
  addComment(number: number, body: string): Promise<void>;
  timeline(number: number): Promise<TimelineEvent[]>;
  issueProjects(nodeId: string): Promise<IssueProjectInfo>;
  board(owner: string, number: number): Promise<Board>;
}

const encode = (value: string): string => encodeURIComponent(value);

/** Most lists are short; five pages of 100 is plenty and keeps a bad answer from looping. */
const MAX_PAGES = 5;

const PROJECT_FIELDS = `
  id title
  fields(first: 50) {
    nodes {
      ... on ProjectV2SingleSelectField { id name options { id name } }
      ... on ProjectV2Field { id name dataType }
    }
  }`;

const DUE_FIELD = /due|deadline|target/i;

/** The project's Status field and a date field for the due date, if it has them. */
export const projectInfoFrom = (node: unknown): ProjectInfo | undefined => {
  const project = asRecord(node);
  if (typeof project.id !== "string") {
    return undefined;
  }
  const fields = asRecord(project.fields).nodes;
  const info: ProjectInfo = { id: project.id, title: typeof project.title === "string" ? project.title : "" };
  for (const item of Array.isArray(fields) ? fields : []) {
    const field = asRecord(item);
    if (typeof field.id !== "string" || typeof field.name !== "string") {
      continue;
    }
    const options = Array.isArray(field.options)
      ? field.options
          .map((option) => asRecord(option))
          .filter((option): option is { id: string; name: string } => typeof option.id === "string" && typeof option.name === "string")
          .map((option) => ({ id: option.id, name: option.name }))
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

export const createGitHubClient = (repo: GitHubRepo, token: string, transport: Transport, userAgent: string): GitHubClient => {
  const headers = (): Record<string, string> => ({
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "User-Agent": userAgent,
    "X-GitHub-Api-Version": "2022-11-28",
  });

  const send = async (
    method: HttpRequest["method"],
    url: string,
    payload?: unknown,
    extra: Record<string, string> = {},
  ): Promise<HttpResponse> => {
    let response: HttpResponse;
    try {
      response = await transport({
        method,
        url,
        headers: { ...headers(), ...extra },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    } catch (error) {
      if (error instanceof GitHubApiError) {
        throw error;
      }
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

  const list = async <T>(
    path: string,
    pick: (item: Record<string, unknown>) => T | undefined,
    pages = MAX_PAGES,
    extra: Record<string, string> = {},
  ): Promise<T[]> => {
    const result: T[] = [];
    for (let page = 1; page <= pages; page += 1) {
      const separator = path.includes("?") ? "&" : "?";
      const response = await send("GET", rest(`${path}${separator}per_page=100&page=${page}`), undefined, extra);
      const items = parseJson(response.body);
      if (!Array.isArray(items)) {
        break;
      }
      for (const item of items) {
        const value = pick(asRecord(item));
        if (value !== undefined) {
          result.push(value);
        }
      }
      if (items.length < 100) {
        break;
      }
    }
    return result;
  };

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
      throw new GitHubApiError("graphql", message || "GitHub GraphQL error");
    }
    return asRecord(body.data);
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
    addSubIssue: async (parentNumber, childId) => {
      await send("POST", rest(`/issues/${parentNumber}/sub_issues`), { sub_issue_id: childId });
    },
    listLabels: () =>
      list("/labels", (item) =>
        typeof item.name === "string"
          ? {
              name: item.name,
              color: typeof item.color === "string" ? item.color : "",
              description: typeof item.description === "string" ? item.description : "",
            }
          : undefined,
      ),
    listMilestones: () =>
      list("/milestones?state=open", (item) =>
        typeof item.number === "number" && typeof item.title === "string" ? { number: item.number, title: item.title } : undefined,
      ),
    listAssignees: () => list("/assignees", (item) => (typeof item.login === "string" ? item.login : undefined)),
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
        .filter((node) => node.closed !== true && typeof node.number === "number" && typeof node.title === "string")
        .map((node) => ({ number: node.number as number, title: node.title as string }));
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
    setStatus: async (projectId, itemId, fieldId, optionId) => {
      await graphql(
        `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
          updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { clientMutationId }
        }`,
        { project: projectId, item: itemId, field: fieldId, option: optionId },
      );
    },
    setDate: async (projectId, itemId, fieldId, date) => {
      await graphql(
        `mutation($project: ID!, $item: ID!, $field: ID!, $date: Date!) {
          updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { date: $date } }) { clientMutationId }
        }`,
        { project: projectId, item: itemId, field: fieldId, date },
      );
    },
    clearDate: async (projectId, itemId, fieldId) => {
      await graphql(
        `mutation($project: ID!, $item: ID!, $field: ID!) {
          clearProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field }) { clientMutationId }
        }`,
        { project: projectId, item: itemId, field: fieldId },
      );
    },
    issueStates: async (numbers, project) => {
      const result = new Map<number, RemoteIssue>();
      const unique = [...new Set(numbers)].filter((value) => Number.isInteger(value) && value > 0);
      const projectPart = project?.dueField
        ? `projectItems(first: 20) { nodes { id project { id } fieldValueByName(name: $due) { ... on ProjectV2ItemFieldDateValue { date } } } }`
        : project
          ? `projectItems(first: 20) { nodes { id project { id } } }`
          : "";
      for (let start = 0; start < unique.length; start += 50) {
        const chunk = unique.slice(start, start + 50);
        const fields = chunk
          .map(
            (value) => `i${value}: issueOrPullRequest(number: ${value}) {
              __typename
              ... on Issue { number state updatedAt id assignees(first: 10) { nodes { login } } ${projectPart} }
            }`,
          )
          .join("\n");
        const declared = project?.dueField ? ", $due: String!" : "";
        const data = await graphql(
          `query($owner: String!, $name: String!${declared}) { repository(owner: $owner, name: $name) { ${fields} } }`,
          project?.dueField ? { owner: repo.owner, name: repo.name, due: project.dueField } : { owner: repo.owner, name: repo.name },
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
            assignees: loginsOf(asRecord(node.assignees).nodes),
            updatedAt: typeof node.updatedAt === "string" ? node.updatedAt : "",
            nodeId: typeof node.id === "string" ? node.id : undefined,
          };
          if (project) {
            const items = asRecord(node.projectItems).nodes;
            const item = (Array.isArray(items) ? items : []).map(asRecord).find((entry) => asRecord(entry.project).id === project.id);
            if (item) {
              issue.itemId = typeof item.id === "string" ? item.id : undefined;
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
        .filter((item) => item.pull_request === undefined && typeof item.number === "number")
        .map((item) => ({
          number: item.number as number,
          closed: item.state === "closed",
          assignees: loginsOf(item.assignees),
          updatedAt: typeof item.updated_at === "string" ? item.updated_at : "",
          nodeId: typeof item.node_id === "string" ? item.node_id : undefined,
        }));
      return { notModified: false, etag: response.headers.etag, issues };
    },
    getIssue: async (number) => {
      const response = await send("GET", rest(`/issues/${number}`), undefined, { Accept: FULL_JSON });
      return issueDetailFrom(parseJson(response.body));
    },
    updateIssue: async (number, patch) => {
      const payload: Record<string, unknown> = {};
      if (patch.title !== undefined) {
        payload.title = patch.title;
      }
      if (patch.body !== undefined) {
        payload.body = patch.body;
      }
      if (patch.state !== undefined) {
        payload.state = patch.state;
      }
      if (patch.stateReason !== undefined) {
        payload.state_reason = patch.stateReason;
      }
      if (patch.labels !== undefined) {
        payload.labels = patch.labels;
      }
      if (patch.assignees !== undefined) {
        payload.assignees = patch.assignees;
      }
      if (patch.milestone !== undefined) {
        payload.milestone = patch.milestone;
      }
      const response = await send("PATCH", rest(`/issues/${number}`), payload, { Accept: FULL_JSON });
      return issueDetailFrom(parseJson(response.body));
    },
    addComment: async (number, body) => {
      await send("POST", rest(`/issues/${number}/comments`), { body });
    },
    timeline: (number) => list(`/issues/${number}/timeline`, timelineEventFrom, 3, { Accept: FULL_JSON }),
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
          return {
            title: typeof project.title === "string" ? project.title : "",
            url: typeof project.url === "string" ? project.url : "",
            status: typeof status === "string" ? status : undefined,
          };
        }),
        subIssues:
          typeof summary.total === "number" && summary.total > 0
            ? { total: summary.total, completed: typeof summary.completed === "number" ? summary.completed : 0 }
            : undefined,
        parent:
          typeof parent.number === "number" ? { number: parent.number, title: typeof parent.title === "string" ? parent.title : "" } : undefined,
      };
    },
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
        info ??= {
          title: typeof project.title === "string" ? project.title : "",
          url: typeof project.url === "string" ? project.url : "",
          fields: boardFieldsFrom(asRecord(project.fields).nodes),
        };
        const connection = asRecord(project.items);
        for (const node of Array.isArray(connection.nodes) ? connection.nodes : []) {
          const item = boardItemFrom(node);
          if (item) {
            items.push(item);
          }
        }
        const pageInfo = asRecord(connection.pageInfo);
        if (pageInfo.hasNextPage !== true || typeof pageInfo.endCursor !== "string") {
          cursor = null;
          break;
        }
        cursor = pageInfo.endCursor;
        truncated = page === MAX_PAGES - 1;
      }
      return { ...(info ?? { title: "", url: "", fields: [] }), items, truncated };
    },
  };
};

const FULL_JSON = "application/vnd.github.full+json";

const loginsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [])
    .map((item) => asRecord(item).login)
    .filter((login): login is string => typeof login === "string");

const labelOf = (value: unknown): IssueLabel | undefined => {
  const label = asRecord(value);
  return typeof label.name === "string" ? { name: label.name, color: typeof label.color === "string" ? label.color : "" } : undefined;
};

const text = (value: unknown): string => (typeof value === "string" ? value : "");

export const issueDetailFrom = (value: unknown): IssueDetail => {
  const issue = asRecord(value);
  if (typeof issue.number !== "number") {
    throw new GitHubApiError("server", "GitHub did not return the issue.");
  }
  const milestone = asRecord(issue.milestone);
  return {
    id: typeof issue.id === "number" ? issue.id : 0,
    nodeId: text(issue.node_id),
    number: issue.number,
    title: text(issue.title),
    body: text(issue.body),
    bodyHtml: text(issue.body_html),
    state: issue.state === "closed" ? "closed" : "open",
    stateReason: typeof issue.state_reason === "string" ? issue.state_reason : undefined,
    url: text(issue.html_url),
    author: text(asRecord(issue.user).login),
    createdAt: text(issue.created_at),
    updatedAt: text(issue.updated_at),
    labels: (Array.isArray(issue.labels) ? issue.labels : []).map(labelOf).filter((label): label is IssueLabel => label !== undefined),
    assignees: loginsOf(issue.assignees),
    milestone: typeof milestone.number === "number" ? { number: milestone.number, title: text(milestone.title) } : undefined,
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

export const timelineEventFrom = (value: Record<string, unknown>): TimelineEvent | undefined => {
  const kind = text(value.event);
  if (!TIMELINE_KINDS.has(kind)) {
    return undefined;
  }
  const actor = text(asRecord(value.actor).login) || text(asRecord(value.user).login);
  const event: TimelineEvent = { kind: kind as TimelineKind, actor, createdAt: text(value.created_at) || text(value.updated_at) };
  if (kind === "commented") {
    event.bodyHtml = text(value.body_html);
  }
  if (kind === "labeled" || kind === "unlabeled") {
    event.label = labelOf(value.label);
  }
  if (kind === "assigned" || kind === "unassigned") {
    event.assignee = text(asRecord(value.assignee).login);
  }
  if (kind === "milestoned" || kind === "demilestoned") {
    event.milestone = text(asRecord(value.milestone).title);
  }
  if (kind === "renamed") {
    const rename = asRecord(value.rename);
    event.rename = { from: text(rename.from), to: text(rename.to) };
  }
  if (kind === "referenced") {
    event.commit = text(value.commit_id).slice(0, 7);
  }
  if (kind === "cross-referenced") {
    const issue = asRecord(asRecord(value.source).issue);
    if (typeof issue.number === "number") {
      const pull = asRecord(issue.pull_request);
      event.source = {
        number: issue.number,
        title: text(issue.title),
        url: text(issue.html_url),
        isPullRequest: issue.pull_request !== undefined,
        state: typeof pull.merged_at === "string" ? "merged" : text(issue.state),
        repository: text(asRecord(issue.repository).full_name),
      };
    }
  }
  return event;
};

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
              ... on Issue { number title url state repository { nameWithOwner } assignees(first: 5) { nodes { login } } labels(first: 10) { nodes { name color } } milestone { title } }
              ... on PullRequest { number title url state repository { nameWithOwner } assignees(first: 5) { nodes { login } } labels(first: 10) { nodes { name color } } milestone { title } }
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
      const field: BoardField = { name: node.name as string, type: FIELD_TYPES[text(node.dataType)] ?? "other" };
      if (Array.isArray(node.options)) {
        field.options = node.options.map((option) => text(asRecord(option).name)).filter(Boolean);
      }
      return field;
    });

export const boardItemFrom = (value: unknown): BoardItem | undefined => {
  const node = asRecord(value);
  const content = asRecord(node.content);
  if (typeof node.id !== "string") {
    return undefined;
  }
  const type = text(node.type);
  const fields: Record<string, string> = {};
  for (const entry of (Array.isArray(asRecord(node.fieldValues).nodes) ? (asRecord(node.fieldValues).nodes as unknown[]) : []).map(asRecord)) {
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
        fields[`${name}:start`] = entry.startDate.slice(0, 10);
        const end = new Date(`${entry.startDate.slice(0, 10)}T00:00:00Z`);
        end.setUTCDate(end.getUTCDate() + Math.max(0, entry.duration - 1));
        fields[`${name}:end`] = end.toISOString().slice(0, 10);
      }
    }
  }
  const isPullRequest = type === "PULL_REQUEST";
  const rawState = text(content.state).toLowerCase();
  const state: BoardItem["state"] = type === "DRAFT_ISSUE" ? "draft" : rawState === "merged" ? "merged" : rawState === "closed" ? "closed" : "open";
  return {
    id: node.id,
    number: typeof content.number === "number" ? content.number : undefined,
    title: text(content.title),
    url: text(content.url),
    state,
    isPullRequest,
    repository: text(asRecord(content.repository).nameWithOwner),
    assignees: loginsOf(asRecord(content.assignees).nodes),
    labels: (Array.isArray(asRecord(content.labels).nodes) ? (asRecord(content.labels).nodes as unknown[]) : [])
      .map(labelOf)
      .filter((label): label is IssueLabel => label !== undefined),
    milestone: text(asRecord(content.milestone).title) || undefined,
    fields,
  };
};

/** Case-insensitive lookup that returns the name as GitHub spells it. */
export const findByName = <T extends { name: string } | string>(items: readonly T[], wanted: string): T | undefined => {
  const key = wanted.trim().toLowerCase();
  return items.find((item) => (typeof item === "string" ? item : item.name).toLowerCase() === key);
};

/**
 * Labels for an issue made without a draft: the configured labels and the
 * TODO's own `#labels` always, the tag only when the repository already has
 * a label with that name. Duplicates (any case) are dropped.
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
  const tagLabel = findByName(existing, tag);
  if (tagLabel) {
    add(tagLabel);
  }
  return result;
};

/** `owner/number`, for example `octo-org/1`. */
export const parseProject = (value: string): { owner: string; number: number } | undefined => {
  const found = /^([^/\s]+)\/(\d+)$/.exec(value.trim());
  if (!found) {
    return undefined;
  }
  const number = Number(found[2]);
  return number > 0 ? { owner: found[1] ?? "", number } : undefined;
};

const STATUS_SYNONYMS: Record<string, readonly string[]> = {
  backlog: ["backlog"],
  todo: ["todo", "to do", "ready", "new"],
  doing: ["doing", "in progress", "in-progress", "wip", "active"],
  done: ["done", "closed", "complete", "completed", "finished"],
};

const PRIORITY_NAMES: Record<string, RegExp> = {
  high: /^(high|urgent|critical|p0|p1)\b|high/i,
  medium: /^(medium|normal|p2)\b|medium/i,
  low: /^(low|p3|p4)\b|low/i,
};

/** Lower case without a leading emoji or symbol: "📋 Backlog" → "backlog". */
const normalizeOption = (name: string): string => name.trim().toLowerCase().replace(/^[^\p{L}\p{N}]+/u, "").trim();

/** The project option for a status name: exact name first, then common synonyms (`doing` → "In progress"). */
export const statusOption = (options: readonly ProjectOption[], wanted: string): ProjectOption | undefined => {
  const key = normalizeOption(wanted);
  if (!key) {
    return undefined;
  }
  const exact = options.find((option) => normalizeOption(option.name) === key);
  if (exact) {
    return exact;
  }
  const synonyms = STATUS_SYNONYMS[key] ?? [];
  return options.find((option) => synonyms.includes(normalizeOption(option.name)));
};

/** The project option for a TodoForge priority (`high`, `medium`, `low`). */
export const priorityOption = (options: readonly ProjectOption[], priority: string): ProjectOption | undefined => {
  const pattern = PRIORITY_NAMES[priority];
  return pattern ? options.find((option) => pattern.test(option.name)) : undefined;
};
