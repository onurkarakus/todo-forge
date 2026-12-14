import * as https from "node:https";

import * as vscode from "vscode";

import { logError } from "../logger";
import { parseRepositorySetting, repoLabel, type GitHubRepo } from "../utils/github";
import {
  createGitHubClient,
  GITHUB_COM,
  GitHubApiError,
  type GitHubClient,
  type HttpResponse,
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
export const httpsTransport: Transport = (request) =>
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
let userAgent = "TodoForge";

/** Fired after TodoForge created issues and wrote their numbers, so sync can record them. */
export const issuesCreated = new vscode.EventEmitter<GitHubRepo>();

export const initGitHub = (version: string): void => {
  userAgent = `TodoForge/${version || "dev"}`;
};

let testToken: string | undefined;

/**
 * Tests replace the transport so nothing reaches GitHub, and may give a token
 * so no sign-in is asked for. Both are cleared with `setTransport(undefined)`.
 */
export const setTransport = (next: Transport | undefined, token?: string): void => {
  transport = next ?? httpsTransport;
  testToken = next ? token : undefined;
};

/** Whether `api` mode is on for this folder. Off in untrusted workspaces. */
export const apiModeFor = (folder: vscode.Uri | undefined): boolean => {
  if (!vscode.workspace.isTrusted) {
    return false;
  }
  return vscode.workspace.getConfiguration("todoforge", folder).get<string>("github.mode") === "api";
};

const providerFor = (repo: GitHubRepo): "github" | "github-enterprise" =>
  repo.base === GITHUB_COM ? "github" : "github-enterprise";

/** For GitHub Enterprise, VS Code signs in to the server in `github-enterprise.uri`. */
const enterpriseReady = async (repo: GitHubRepo, silent = false): Promise<boolean> => {
  if (repo.base === GITHUB_COM) {
    return true;
  }
  const uri = (vscode.workspace.getConfiguration("github-enterprise").get<string>("uri") ?? "").trim();
  let host = "";
  try {
    host = uri ? new URL(uri).host.toLowerCase() : "";
  } catch {
    host = "";
  }
  if (host === new URL(repo.base).host.toLowerCase()) {
    return true;
  }
  if (silent) {
    return false;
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

export interface ClientOptions {
  /** Also asks for the `project` scope (GitHub Projects). */
  project?: boolean;
  /** Ask VS Code for a fresh sign-in, after GitHub refused the old one. */
  fresh?: boolean;
  /** Do not show a sign-in prompt; resolve undefined when not signed in. */
  silent?: boolean;
}

/** A client signed in with VS Code's GitHub account, or undefined when the user does not sign in. */
export const clientFor = async (repo: GitHubRepo, options: ClientOptions = {}): Promise<GitHubClient | undefined> => {
  if (!(await enterpriseReady(repo, options.silent))) {
    return undefined;
  }
  if (testToken) {
    return createGitHubClient(repo, testToken, (request) => transport(request), userAgent);
  }
  const scopes = options.project ? ["repo", "project"] : ["repo"];
  let session: vscode.AuthenticationSession | undefined;
  try {
    if (options.silent) {
      session = await vscode.authentication.getSession(providerFor(repo), scopes, { silent: true });
    } else if (options.fresh) {
      session = await vscode.authentication.getSession(providerFor(repo), scopes, {
        forceNewSession: { detail: vscode.l10n.t("GitHub did not accept the last sign-in. Sign in again to create the issue.") },
      });
    } else {
      session = await vscode.authentication.getSession(providerFor(repo), scopes, { createIfNone: true });
    }
  } catch (error) {
    logError("GitHub sign-in did not finish", error);
    return undefined;
  }
  if (!session) {
    return undefined;
  }
  return createGitHubClient(repo, session.accessToken, (request) => transport(request), userAgent);
};

/** `owner/repo` for github.com, the full URL for GitHub Enterprise: the form the Repository field takes. */
export const repositoryText = (repo: GitHubRepo): string =>
  repo.base === GITHUB_COM ? `${repo.owner}/${repo.name}` : `${repo.base}/${repo.owner}/${repo.name}`;

export const sameRepo = (a: GitHubRepo, b: GitHubRepo): boolean =>
  a.base === b.base && a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

export const repoFromText = (value: string): GitHubRepo | undefined => parseRepositorySetting(value);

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
      return vscode.l10n.t("Your GitHub sign-in cannot change GitHub Projects. Sign in again and allow the project permission.");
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
    case "network":
      return vscode.l10n.t("Could not reach GitHub: {0}", error.message);
    default:
      return vscode.l10n.t("GitHub answered with an error: {0}", error.message);
  }
};

export const isAuthError = (error: unknown): boolean => error instanceof GitHubApiError && (error.kind === "auth" || error.kind === "scope");

/** Small per-window cache for lists that rarely change (labels, assignees). */
const cache = new Map<string, { at: number; value: unknown }>();
const CACHE_MS = 5 * 60 * 1000;

export const cached = async <T>(key: string, load: () => Promise<T>): Promise<T> => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return hit.value as T;
  }
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
};

export const clearGitHubCache = (): void => {
  cache.clear();
};
