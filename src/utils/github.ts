/**
 * GitHub issue links built from local data only. Nothing here calls GitHub:
 * the result is a `/issues/new` URL that the user opens in the browser,
 * where GitHub fills the form and the user reviews and submits it.
 */

export interface GitHubRepo {
  /** `https://github.com` or a GitHub Enterprise host such as `https://ghe.example.com`. */
  base: string;
  owner: string;
  name: string;
}

export interface GitRemote {
  name: string;
  url: string;
}

export interface IssueItem {
  tag: string;
  text: string;
  /** Path relative to the repository root, with `/` separators. */
  path: string;
  /** 1-based line, or undefined when a line number would be misleading (a notebook cell). */
  line?: number;
  /** Cell number (1-based) in a notebook. */
  cell?: number;
  /** Commit that holds this exact line; used for a permalink. */
  commit?: string;
  owner?: string;
  due?: string;
  priority?: string;
  labels?: readonly string[];
}

export interface IssueFields {
  title: string;
  body: string;
  labels?: readonly string[];
  /** `owner/number`, for example `octo-org/1`. */
  project?: string;
}

/** GitHub answers 414 for long URLs; the body is cut well before that. */
export const MAX_ISSUE_URL_LENGTH = 7000;

const NAME = /^[A-Za-z0-9_.-]+$/;

const valid = (owner: string, name: string): boolean => {
  return NAME.test(owner) && NAME.test(name) && name !== "." && name !== "..";
};

const stripGit = (value: string): string => value.replace(/\.git$/i, "").replace(/\/+$/, "");

/**
 * A repository from a git remote URL. Only github.com remotes are recognised;
 * a GitHub Enterprise repository is set with `todoforge.github.repository`.
 * Accepts `https://github.com/o/r(.git)`, `git@github.com:o/r.git`,
 * `ssh://git@github.com/o/r.git` and `git://github.com/o/r.git`.
 */
export const parseGitHubRemote = (url: string): GitHubRepo | undefined => {
  const value = url.trim();
  const scp = /^[\w.-]+@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(value);
  if (scp) {
    const owner = scp[1] ?? "";
    const name = scp[2] ?? "";
    return valid(owner, name) ? { base: "https://github.com", owner, name } : undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  if (parsed.hostname.toLowerCase() !== "github.com" || !/^(https?|ssh|git|git\+ssh):$/i.test(parsed.protocol)) {
    return undefined;
  }
  const parts = stripGit(parsed.pathname).split("/").filter(Boolean);
  if (parts.length !== 2) {
    return undefined;
  }
  const [owner, name] = parts as [string, string];
  return valid(owner, name) ? { base: "https://github.com", owner, name } : undefined;
};

/**
 * The `todoforge.github.repository` setting: `owner/repo` for github.com, or a
 * full `https://host/owner/repo` URL for GitHub Enterprise.
 */
export const parseRepositorySetting = (value: string): GitHubRepo | undefined => {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const short = /^([^/\s]+)\/([^/\s]+)$/.exec(trimmed);
  if (short) {
    const owner = short[1] ?? "";
    const name = stripGit(short[2] ?? "");
    return valid(owner, name) ? { base: "https://github.com", owner, name } : undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return undefined;
  }
  const parts = stripGit(parsed.pathname).split("/").filter(Boolean);
  if (parts.length !== 2) {
    return undefined;
  }
  const [owner, name] = parts as [string, string];
  return valid(owner, name) ? { base: `https://${parsed.host}`, owner, name } : undefined;
};

/** The remote to use: `origin` when it is on GitHub, then `upstream`, then any GitHub remote. */
export const pickGitHubRepo = (remotes: readonly GitRemote[]): GitHubRepo | undefined => {
  const order = (remote: GitRemote): number => (remote.name === "origin" ? 0 : remote.name === "upstream" ? 1 : 2);
  const sorted = [...remotes].sort((a, b) => order(a) - order(b));
  for (const remote of sorted) {
    const repo = parseGitHubRemote(remote.url);
    if (repo) {
      return repo;
    }
  }
  return undefined;
};

/** Parses `git config --get-regexp ^remote\..*\.url$` output. */
export const parseRemoteConfig = (output: string): GitRemote[] => {
  const remotes: GitRemote[] = [];
  for (const line of output.split(/\r?\n/)) {
    const found = /^remote\.(.+)\.url\s+(\S+)\s*$/.exec(line.trim());
    if (found) {
      remotes.push({ name: found[1] ?? "", url: found[2] ?? "" });
    }
  }
  return remotes;
};

/** Same server and repository; owner and name are not case-sensitive on GitHub. */
export const sameRepo = (a: GitHubRepo, b: GitHubRepo): boolean =>
  a.base === b.base && a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

export const repoLabel = (repo: GitHubRepo): string => {
  return repo.base === "https://github.com" ? `${repo.owner}/${repo.name}` : `${repo.base.replace(/^https:\/\//, "")}/${repo.owner}/${repo.name}`;
};

const encodePath = (value: string): string => value.split("/").map(encodeURIComponent).join("/");

/** A link to the line: a permalink when the commit is known, otherwise undefined. */
export const lineLink = (repo: GitHubRepo, item: IssueItem): string | undefined => {
  if (!item.commit) {
    return undefined;
  }
  const anchor = item.line !== undefined && item.cell === undefined ? `#L${item.line}` : "";
  return `${repo.base}/${repo.owner}/${repo.name}/blob/${item.commit}/${encodePath(item.path)}${anchor}`;
};

const location = (item: IssueItem): string => {
  if (item.cell !== undefined) {
    return `${item.path} · cell ${item.cell}`;
  }
  return item.line !== undefined ? `${item.path}:${item.line}` : item.path;
};

/** Escapes text that GitHub would otherwise turn into mentions, references or markup. */
const plain = (value: string): string => {
  return value.replace(/[\\`*_[\]<>]/g, (char) => `\\${char}`).replace(/@(?=\w)/g, "@​");
};

const code = (value: string): string => {
  const longest = Math.max(0, ...[...value.matchAll(/`+/g)].map((found) => found[0].length));
  const fence = "`".repeat(longest + 1);
  const pad = value.startsWith("`") || value.endsWith("`") ? " " : "";
  return `${fence}${pad}${value}${pad}${fence}`;
};

const where = (repo: GitHubRepo, item: IssueItem): string => {
  const link = lineLink(repo, item);
  const text = code(location(item));
  return link ? `[${text}](${link})` : text;
};

const details = (item: IssueItem): string[] => {
  const parts: string[] = [];
  if (item.owner) {
    parts.push(`owner ${code(item.owner)}`);
  }
  if (item.due) {
    parts.push(`due ${item.due}`);
  }
  if (item.priority) {
    parts.push(`priority ${item.priority}`);
  }
  if (item.labels && item.labels.length > 0) {
    parts.push(`labels ${item.labels.map((label) => code(`#${label}`)).join(" ")}`);
  }
  return parts;
};

const MAX_TITLE = 200;

export const issueTitle = (item: IssueItem): string => {
  const text = item.text.trim() || `${item.tag} in ${location(item)}`;
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1)}…` : text;
};

/** The issue body for one TODO. */
export const singleIssueBody = (repo: GitHubRepo, item: IssueItem): string => {
  const lines = [`${item.tag} in ${where(repo, item)}`];
  const extra = details(item);
  if (extra.length > 0) {
    lines.push("", extra.join(" · "));
  }
  if (item.text.trim().length > MAX_TITLE) {
    lines.push("", plain(item.text.trim()));
  }
  return lines.join("\n");
};

/** One task-list line per TODO. */
export const checklistLine = (repo: GitHubRepo, item: IssueItem): string => {
  const extra = details(item);
  const suffix = extra.length > 0 ? ` (${extra.join(", ")})` : "";
  const text = item.text.trim() ? plain(item.text.trim()) : item.tag;
  return `- [ ] ${item.tag}: ${text} · ${where(repo, item)}${suffix}`;
};

/** GitHub refuses issue bodies over 65,536 characters; stay well below. */
export const MAX_ISSUE_BODY_LENGTH = 60000;

/**
 * The body of an issue created through the API: the single-TODO body, or a
 * task list for several, cut with "…and N more" when it would be too long.
 */
export const issueBody = (repo: GitHubRepo, items: readonly IssueItem[]): { body: string; included: number } => {
  const first = items[0];
  if (!first) {
    return { body: "", included: 0 };
  }
  if (items.length === 1) {
    return { body: singleIssueBody(repo, first).slice(0, MAX_ISSUE_BODY_LENGTH), included: 1 };
  }
  const lines: string[] = [];
  let size = 0;
  for (const item of items) {
    const line = checklistLine(repo, item);
    if (lines.length > 0 && size + line.length + 40 > MAX_ISSUE_BODY_LENGTH) {
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  const rest = items.length - lines.length;
  return { body: rest > 0 ? [...lines, "", `…and ${rest} more.`].join("\n") : lines.join("\n"), included: lines.length };
};

export const newIssueUrl = (repo: GitHubRepo, fields: IssueFields): string => {
  const params = new URLSearchParams();
  params.set("title", fields.title);
  params.set("body", fields.body);
  const labels = (fields.labels ?? []).map((label) => label.trim()).filter(Boolean);
  if (labels.length > 0) {
    params.set("labels", labels.join(","));
  }
  const project = fields.project?.trim();
  if (project && /^[^/\s]+\/\d+$/.test(project)) {
    params.set("projects", project);
  }
  return `${repo.base}/${repo.owner}/${repo.name}/issues/new?${params.toString()}`;
};

/**
 * The issue URL for one or more TODOs. With several, the body is a task list;
 * lines that would push the URL past the limit are left out and counted.
 */
export const issueUrlFor = (
  repo: GitHubRepo,
  items: readonly IssueItem[],
  options: { title?: string; labels?: readonly string[]; project?: string } = {},
): { url: string; included: number } => {
  const first = items[0];
  if (!first) {
    throw new Error("No TODOs to put in the issue.");
  }
  const base = { labels: options.labels, project: options.project };
  if (items.length === 1) {
    const title = options.title ?? issueTitle(first);
    let body = singleIssueBody(repo, first);
    let url = newIssueUrl(repo, { ...base, title, body });
    while (url.length > MAX_ISSUE_URL_LENGTH && body.length > 0) {
      body = `${body.slice(0, Math.floor(body.length * 0.8))}…`;
      url = newIssueUrl(repo, { ...base, title, body });
    }
    return { url, included: 1 };
  }
  const title = options.title ?? `${items.length} TODOs`;
  const lines: string[] = [];
  let url = newIssueUrl(repo, { ...base, title, body: "" });
  for (const [index, item] of items.entries()) {
    const next = [...lines, checklistLine(repo, item)];
    const rest = items.length - index - 1;
    const body = rest > 0 ? [...next, "", `…and ${rest} more.`].join("\n") : next.join("\n");
    const candidate = newIssueUrl(repo, { ...base, title, body });
    if (candidate.length > MAX_ISSUE_URL_LENGTH && lines.length > 0) {
      const left = items.length - lines.length;
      url = newIssueUrl(repo, { ...base, title, body: [...lines, "", `…and ${left} more.`].join("\n") });
      return { url, included: lines.length };
    }
    lines.push(checklistLine(repo, item));
    url = candidate;
  }
  return { url, included: lines.length };
};

/** `12`, `#12` or an issue URL such as `https://github.com/o/r/issues/12`. */
export const parseIssueNumber = (input: string): number | undefined => {
  const value = input.trim();
  const found = /^#?(\d{1,9})$/.exec(value) ?? /\/(?:issues|pull)\/(\d{1,9})(?:[/?#].*)?$/.exec(value);
  if (!found) {
    return undefined;
  }
  const number = Number(found[1]);
  return number > 0 ? number : undefined;
};

/** `todoforge.general.ticketUrl` for this repository. */
export const ticketTemplate = (repo: GitHubRepo): string => `${repo.base}/${repo.owner}/${repo.name}/issues/\${token}`;
