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

export type GitHubErrorKind = "auth" | "forbidden" | "notFound" | "rateLimit" | "gone" | "validation" | "server" | "network";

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

export interface GitHubClient {
  createIssue(issue: NewIssue): Promise<CreatedIssue>;
  listLabels(): Promise<Label[]>;
  /** Open and closed milestones. */
  listMilestones(): Promise<Milestone[]>;
  /** Logins that can be assigned to issues in the repository. */
  listAssignees(): Promise<string[]>;
  /** Makes an issue a sub-issue of another; `childId` is the database id, not the number. */
  addSubIssue(parentNumber: number, childId: number): Promise<void>;
}

export const GITHUB_COM = "https://github.com";

export const apiBase = (repo: GitHubRepo): string =>
  repo.base === GITHUB_COM ? "https://api.github.com" : `${repo.base}/api/v3`;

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

/** Label, milestone and assignee lists are short; five pages of 100 is plenty and keeps a bad answer from looping. */
const MAX_PAGES = 5;

export const createGitHubClient = (repo: GitHubRepo, token: string, transport: Transport, userAgent: string): GitHubClient => {
  const send = async (method: HttpRequest["method"], url: string, payload?: unknown): Promise<HttpResponse> => {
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
        },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    } catch (error) {
      throw new GitHubApiError("network", error instanceof Error ? error.message : String(error));
    }
    if (response.status < 200 || response.status >= 300) {
      throw errorFromResponse(response);
    }
    return response;
  };

  const rest = (path: string): string => `${apiBase(repo)}/repos/${encode(repo.owner)}/${encode(repo.name)}${path}`;

  /** Every page of a list, up to MAX_PAGES. */
  const listAll = async (path: string): Promise<Record<string, unknown>[]> => {
    const all: Record<string, unknown>[] = [];
    const join = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const response = await send("GET", rest(`${path}${join}per_page=100&page=${page}`));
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
