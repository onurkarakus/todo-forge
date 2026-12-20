import * as https from "node:https";

import * as vscode from "vscode";

import { logError } from "../logger";
import { repoLabel, type GitHubRepo } from "../utils/github";
import {
  createGitHubClient,
  GITHUB_COM,
  GitHubApiError,
  parseProject,
  type GitHubClient,
  type HttpResponse,
  type Label,
  type Milestone,
  type ProjectInfo,
  type ProjectSummary,
  type Transport,
} from "../utils/githubApi";

/**
 * GitHub access for `todoforge.github.mode: api`. Every request starts from a
 * user action; nothing here runs at activation. The token comes from VS Code's
 * own GitHub sign-in each time and is never stored by TodoForge.
 */

const TIMEOUT_MS = 15000;
const MAX_BODY = 8 * 1024 * 1024;

/** Node's https module, so VS Code's proxy settings apply. */
const httpsTransport: Transport = (request) =>
  new Promise<HttpResponse>((resolve, reject) => {
    const body = request.body === undefined ? undefined : Buffer.from(request.body, "utf8");
    const headers: Record<string, string | number> = { ...request.headers };
    if (body) {
      headers["Content-Length"] = body.length;
    }
    const req = https.request(new URL(request.url), { method: request.method, headers, timeout: TIMEOUT_MS }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          req.destroy(new Error("GitHub sent an answer that is too large."));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        const flat: Record<string, string | undefined> = {};
        for (const [key, value] of Object.entries(res.headers)) {
          flat[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
        }
        resolve({ status: res.statusCode ?? 0, headers: flat, body: Buffer.concat(chunks).toString("utf8") });
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error(`GitHub did not answer within ${TIMEOUT_MS / 1000} seconds.`)));
    req.on("error", reject);
    if (body) {
      req.write(body);
    }
    req.end();
  });

let transport: Transport = httpsTransport;
let testToken: string | undefined;

/**
 * Tests replace the transport so nothing reaches GitHub, and may give a token
 * so no sign-in is asked for. Both are cleared with `setTransport(undefined)`.
 */
export const setTransport = (next: Transport | undefined, token?: string): void => {
  transport = next ?? httpsTransport;
  testToken = next ? token : undefined;
};

const userAgent = (): string => {
  const version = (vscode.extensions.getExtension("onurkarakus.todoforge")?.packageJSON as { version?: unknown } | undefined)?.version;
  return `TodoForge/${typeof version === "string" ? version : "dev"}`;
};

/** Whether `api` mode is on for this folder. Off in untrusted workspaces. */
export const apiModeFor = (folder: vscode.Uri | undefined): boolean =>
  vscode.workspace.isTrusted && vscode.workspace.getConfiguration("todoforge", folder).get<string>("github.mode") === "api";

const enterpriseHost = (): string => {
  const uri = (vscode.workspace.getConfiguration("github-enterprise").get<string>("uri") ?? "").trim();
  try {
    return uri ? new URL(uri).host.toLowerCase() : "";
  } catch {
    return "";
  }
};

const providerFor = (repo: GitHubRepo): string => (repo.base === GITHUB_COM ? "github" : "github-enterprise");

/** For GitHub Enterprise, VS Code signs in to the server in `github-enterprise.uri`. */
const enterpriseReady = async (repo: GitHubRepo): Promise<boolean> => {
  if (repo.base === GITHUB_COM || enterpriseHost() === new URL(repo.base).host.toLowerCase()) {
    return true;
  }
  const open = vscode.l10n.t("Open Setting");
  const choice = await vscode.window.showWarningMessage(
    vscode.l10n.t("To sign in to {0}, set github-enterprise.uri to {1}.", repoLabel(repo), repo.base),
    open,
  );
  if (choice === open) {
    await vscode.commands.executeCommand("workbench.action.openSettings", "github-enterprise.uri");
  }
  return false;
};

export interface SignInOptions {
  /** Ask for a new sign-in, after GitHub refused the old one or it lacked a scope. */
  fresh?: boolean;
  /** Also ask for the `project` scope, needed to add issues to a GitHub project. */
  project?: boolean;
}

const scopesFor = (options: SignInOptions): string[] => (options.project ? ["repo", "project"] : ["repo"]);

/**
 * A client signed in with VS Code's GitHub account (scope `repo`, and
 * `project` only when a project is used), or undefined when the user does
 * not sign in.
 */
export const clientFor = async (repo: GitHubRepo, options: SignInOptions = {}): Promise<GitHubClient | undefined> => {
  if (!(await enterpriseReady(repo))) {
    return undefined;
  }
  const send: Transport = (request) => transport(request);
  if (testToken) {
    return createGitHubClient(repo, testToken, send, userAgent());
  }
  let session: vscode.AuthenticationSession | undefined;
  try {
    session = options.fresh
      ? await vscode.authentication.getSession(providerFor(repo), scopesFor(options), {
          forceNewSession: { detail: vscode.l10n.t("GitHub did not accept the last sign-in. Sign in again to create the issue.") },
        })
      : await vscode.authentication.getSession(providerFor(repo), scopesFor(options), { createIfNone: true });
  } catch (error) {
    logError("GitHub sign-in did not finish", error);
    return undefined;
  }
  return session ? createGitHubClient(repo, session.accessToken, send, userAgent()) : undefined;
};

/**
 * A client only when VS Code already has a GitHub sign-in with the `repo`
 * scope (and `project` when asked); never asks. Used for suggestions while typing.
 */
export const quietClientFor = async (repo: GitHubRepo, project = false): Promise<GitHubClient | undefined> => {
  if (repo.base !== GITHUB_COM && enterpriseHost() !== new URL(repo.base).host.toLowerCase()) {
    return undefined;
  }
  const send: Transport = (request) => transport(request);
  if (testToken) {
    return createGitHubClient(repo, testToken, send, userAgent());
  }
  try {
    const session = await vscode.authentication.getSession(providerFor(repo), scopesFor({ project }), { silent: true });
    return session ? createGitHubClient(repo, session.accessToken, send, userAgent()) : undefined;
  } catch (error) {
    logError("Checking the GitHub sign-in failed", error);
    return undefined;
  }
};

const timeOf = (date: Date): string => date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** A plain sentence for a failed request, naming the repository and what to do. */
export const describeError = (error: unknown, repo: GitHubRepo): string => {
  const label = repoLabel(repo);
  if (!(error instanceof GitHubApiError)) {
    return vscode.l10n.t("GitHub request failed: {0}", error instanceof Error ? error.message : String(error));
  }
  switch (error.kind) {
    case "auth":
      return vscode.l10n.t("GitHub did not accept your sign-in for {0}. Sign in again.", label);
    case "scope":
      return vscode.l10n.t("Your GitHub sign-in does not allow access to projects. Sign in again and allow it.");
    case "forbidden":
      return vscode.l10n.t(
        "GitHub refused the request for {0}: {1}. If the organization uses single sign-on, authorize your sign-in for it on GitHub.",
        label,
        error.message,
      );
    case "notFound":
      return vscode.l10n.t("{0} was not found, or your GitHub account has no access to it. {1}", label, error.message);
    case "rateLimit":
      return error.resetAt
        ? vscode.l10n.t("GitHub's rate limit is reached. Try again after {0}.", timeOf(error.resetAt))
        : vscode.l10n.t("GitHub's rate limit is reached. Try again in a few minutes.");
    case "gone":
      return vscode.l10n.t("Issues are turned off in {0}.", label);
    case "validation":
      return vscode.l10n.t("GitHub did not accept the issue: {0}", error.message);
    case "graphql":
      return vscode.l10n.t("GitHub answered with an error: {0}", error.message);
    case "network":
      return vscode.l10n.t("Could not reach GitHub: {0}", error.message);
    default:
      return vscode.l10n.t("GitHub answered with an error: {0}", error.message);
  }
};

/** A refused sign-in, or one without the `project` scope: both are fixed by signing in again. */
export const isAuthError = (error: unknown): boolean => error instanceof GitHubApiError && (error.kind === "auth" || error.kind === "scope");

/** Labels, milestones and assignees rarely change, so they are kept for five minutes per window. */
const listCache = new Map<string, { at: number; value: Promise<unknown> }>();
const CACHE_MS = 5 * 60 * 1000;

const cached = <T>(repo: GitHubRepo, kind: string, load: () => Promise<T>): Promise<T> => {
  const key = `${kind} ${repo.base}/${repo.owner}/${repo.name}`.toLowerCase();
  const hit = listCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return hit.value as Promise<T>;
  }
  // The promise is kept, so suggestions typed while the list loads share one request.
  const value = load();
  listCache.set(key, { at: Date.now(), value });
  value.catch(() => listCache.delete(key));
  return value;
};

export const repoLabels = (client: GitHubClient, repo: GitHubRepo): Promise<Label[]> => cached(repo, "labels", () => client.listLabels());

export const repoLabelNames = async (client: GitHubClient, repo: GitHubRepo): Promise<string[]> =>
  (await repoLabels(client, repo)).map((label) => label.name);

export const repoMilestones = (client: GitHubClient, repo: GitHubRepo): Promise<Milestone[]> =>
  cached(repo, "milestones", () => client.listMilestones());

export const repoAssignees = (client: GitHubClient, repo: GitHubRepo): Promise<string[]> =>
  cached(repo, "assignees", () => client.listAssignees());

/** A project's fields, by `owner/number`, kept like the lists above. */
export const projectFor = (client: GitHubClient, repo: GitHubRepo, value: string): Promise<ProjectInfo> => {
  const parsed = parseProject(value);
  if (!parsed) {
    return Promise.reject(new GitHubApiError("validation", vscode.l10n.t("Projects should be owner/number, for example octo-org/1.")));
  }
  return cached(repo, `project ${parsed.owner}/${parsed.number}`, () => client.findProject(parsed.owner, parsed.number));
};

export const ownerProjects = (client: GitHubClient, repo: GitHubRepo): Promise<ProjectSummary[]> =>
  cached(repo, "projects", () => client.listProjects(repo.owner));
