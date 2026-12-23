/**
 * HTML for the read-only issue view. Pure, so it is tested without VS Code.
 *
 * Every text from GitHub is escaped. Issue and comment bodies are the HTML
 * GitHub rendered and sanitized; they are cleaned again here, and the page's
 * Content Security Policy runs no script but the view's own (by nonce) and
 * loads nothing from other sites but images.
 */

import type { IssueDetail, IssueLabel, IssueProjectInfo, TimelineEvent } from "./githubApi";

export type Strings = Record<string, string>;

export const escapeHtml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const e = escapeHtml;

/** Elements removed with everything inside them. */
const DROP_WITH_CONTENT = ["script", "style", "iframe", "frame", "frameset", "object", "embed", "noscript", "template", "applet", "title"];
/** Elements removed while their text stays. */
const DROP_TAG = ["form", "input", "button", "textarea", "select", "option", "meta", "link", "base", "html", "head", "body"];

const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "xlink:href", "poster", "background", "srcset"]);

/** Links may go to the web, to mail, or to a place on the page; images may be web images or inline pictures. */
const safeUrl = (name: string, value: string): boolean => {
  const url = value.replace(/[\u0000-\u0020]/g, "").toLowerCase();
  if (name === "src" || name === "srcset" || name === "poster") {
    return url.startsWith("https://") || url.startsWith("http://") || /^data:image\/(png|gif|jpe?g|webp);/.test(url);
  }
  if (name === "href") {
    return url.startsWith("https://") || url.startsWith("http://") || url.startsWith("mailto:") || url.startsWith("#");
  }
  return false;
};

const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const cleanTag = (closing: string, name: string, rest: string): string => {
  const tag = name.toLowerCase();
  if (DROP_TAG.includes(tag)) {
    return "";
  }
  if (closing) {
    return `</${tag}>`;
  }
  const kept: string[] = [];
  for (const found of rest.matchAll(ATTRIBUTE)) {
    const attr = (found[1] ?? "").toLowerCase();
    const value = found[2] ?? found[3] ?? found[4] ?? "";
    // Event handlers and inline styles never pass; links and images only to safe places.
    if (attr.startsWith("on") || attr === "style" || attr === "srcdoc" || attr === "formaction") {
      continue;
    }
    if (URL_ATTRIBUTES.has(attr) && !safeUrl(attr, value)) {
      continue;
    }
    kept.push(found[2] === undefined && found[3] === undefined && found[4] === undefined ? attr : `${attr}="${e(value)}"`);
  }
  const selfClosing = /\/\s*$/.test(rest) ? " /" : "";
  return `<${tag}${kept.length > 0 ? ` ${kept.join(" ")}` : ""}${selfClosing}>`;
};

/**
 * A second clean-up of HTML that GitHub already sanitized: no scripts,
 * frames, forms or event handlers, and no `javascript:` links. Comments go too.
 */
export const sanitizeHtml = (html: string): string => {
  let out = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const tag of DROP_WITH_CONTENT) {
    out = out.replace(new RegExp(`<${tag}\\b[\\s\\S]*?(?:</${tag}\\s*>|$)`, "gi"), "");
  }
  return out.replace(/<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (_whole, closing: string, name: string, rest: string) =>
    cleanTag(closing, name, rest),
  );
};

/** Black or white text, whichever reads better on a label color. */
export const labelTextColor = (hex: string): string => {
  const value = /^[0-9a-f]{6}$/i.test(hex) ? hex : "808080";
  const [r, g, b] = [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16) / 255);
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0) > 0.55 ? "#1f2328" : "#ffffff";
};

const safeColor = (hex: string): string => (/^[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : "808080");

/** The color goes in data attributes; the view's script paints it, since the CSP blocks inline styles. */
export const labelChip = (label: IssueLabel): string =>
  `<span class="label" data-bg="${safeColor(label.color)}" data-fg="${labelTextColor(label.color)}">${e(label.name)}</span>`;

const time = (iso: string): string => (iso ? `<time datetime="${e(iso)}">${e(iso.slice(0, 10))}</time>` : "");

const STYLE = `
:root { color-scheme: light dark; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 20px 24px; line-height: 1.5; }
a { color: var(--vscode-textLink-foreground); }
button { font: inherit; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid transparent; border-radius: 3px; padding: 3px 10px; cursor: pointer; }
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.link { background: none; border: none; color: var(--vscode-textLink-foreground); padding: 0 4px; }
.muted { color: var(--vscode-descriptionForeground); }
.error { color: var(--vscode-errorForeground); }
.label { display: inline-block; border-radius: 10px; padding: 0 8px; margin: 0 4px 4px 0; font-size: 12px; font-weight: 600; }
.badge { display: inline-block; border-radius: 12px; padding: 2px 10px; font-size: 12px; font-weight: 600; color: #fff; }
.badge.open { background: #1f883d; } .badge.closed, .badge.merged { background: #8250df; } .badge.not_planned { background: #6e7781; }
.toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 12px 0; }
.issue-head h1 { font-size: 1.6em; font-weight: 400; margin: 16px 0 4px; }
.issue-head .number { color: var(--vscode-descriptionForeground); }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 240px; gap: 24px; }
@media (max-width: 720px) { .layout { grid-template-columns: 1fr; } }
.markdown-body img { max-width: 100%; }
.markdown-body pre { background: var(--vscode-textCodeBlock-background); padding: 8px; overflow: auto; }
.markdown-body code { font-family: var(--vscode-editor-font-family); }
.comment { border: 1px solid var(--vscode-panel-border); border-radius: 6px; margin: 12px 0; }
.comment > header { background: var(--vscode-sideBarSectionHeader-background, rgba(128,128,128,.1)); padding: 6px 12px; border-bottom: 1px solid var(--vscode-panel-border); }
.comment > .markdown-body { padding: 4px 12px; }
.event { border-left: 2px solid var(--vscode-panel-border); padding: 4px 0 8px 12px; margin-left: 8px; }
.side section { border-bottom: 1px solid var(--vscode-panel-border); padding: 8px 0 12px; }
.side h3 { font-size: 12px; margin: 0 0 6px; color: var(--vscode-descriptionForeground); }
`;

/** The view's only script: paints label colors and sends button clicks to the extension. */
const SCRIPT = `
const vscode = acquireVsCodeApi();
for (const el of document.querySelectorAll('[data-bg]')) { el.style.backgroundColor = '#' + el.dataset.bg; el.style.color = el.dataset.fg; }
document.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) { return; }
  event.preventDefault();
  vscode.postMessage({ type: target.dataset.action, value: target.dataset.value });
});
`;

export const pageShell = (options: { nonce: string; cspSource: string; title: string; body: string }): string => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data: ${options.cspSource}; style-src 'nonce-${options.nonce}'; script-src 'nonce-${options.nonce}'; form-action 'none'; base-uri 'none';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${e(options.title)}</title>
<style nonce="${options.nonce}">${STYLE}</style>
</head>
<body>
${options.body}
<script nonce="${options.nonce}">${SCRIPT}</script>
</body>
</html>`;

export interface IssueViewData {
  issue: IssueDetail;
  timeline: readonly TimelineEvent[];
  /** Undefined when the projects could not be read, usually for lack of the `project` scope. */
  projects?: IssueProjectInfo;
  /** TODOs in this workspace that carry the issue number. */
  todos: readonly { id: string; label: string; where: string }[];
}

const eventLine = (event: TimelineEvent, s: Strings): string => {
  const who = event.actor ? `<strong>${e(event.actor)}</strong> ` : "";
  const when = ` <span class="muted">${time(event.createdAt)}</span>`;
  switch (event.kind) {
    case "commented":
      return `<article class="comment"><header>${who}<span class="muted">${e(s.commented)}</span>${when}</header><div class="markdown-body">${sanitizeHtml(event.bodyHtml ?? "")}</div></article>`;
    case "labeled":
    case "unlabeled":
      return `<div class="event">${who}${e(event.kind === "labeled" ? s.addedLabel : s.removedLabel)} ${event.label ? labelChip(event.label) : ""}${when}</div>`;
    case "assigned":
    case "unassigned":
      return `<div class="event">${who}${e(event.kind === "assigned" ? s.assigned : s.unassigned)} <strong>${e(event.assignee ?? "")}</strong>${when}</div>`;
    case "milestoned":
    case "demilestoned":
      return `<div class="event">${who}${e(event.kind === "milestoned" ? s.milestoned : s.demilestoned)} <strong>${e(event.milestone ?? "")}</strong>${when}</div>`;
    case "renamed":
      return `<div class="event">${who}${e(s.renamed)} <del>${e(event.rename?.from ?? "")}</del> → ${e(event.rename?.to ?? "")}${when}</div>`;
    case "closed":
    case "reopened":
      return `<div class="event">${who}${e(event.kind === "closed" ? s.closedIt : s.reopenedIt)}${when}</div>`;
    case "referenced":
      return `<div class="event">${who}${e(s.referenced)} <code>${e(event.commit ?? "")}</code>${when}</div>`;
    case "cross-referenced": {
      const source = event.source;
      if (!source) {
        return "";
      }
      const state = source.state === "merged" ? "merged" : source.state === "closed" ? "closed" : "open";
      const link = safeUrl("href", source.url)
        ? `<a href="${e(source.url)}">${e(source.repository)}#${source.number} ${e(source.title)}</a>`
        : `${e(source.repository)}#${source.number} ${e(source.title)}`;
      return `<div class="event">${who}${e(s.mentioned)} ${e(source.isPullRequest ? s.pullRequest : s.issue)} ${link} <span class="badge ${state}">${e(source.state)}</span>${when}</div>`;
    }
    default:
      return "";
  }
};

const none = (s: Strings): string => `<span class="muted">${e(s.noneYet)}</span>`;

/** The page body: title, state and toolbar, description, timeline and the sidebar. */
export const renderIssueBody = (data: IssueViewData, s: Strings): string => {
  const { issue } = data;
  const reason = issue.state === "closed" && issue.stateReason === "not_planned" ? "not_planned" : issue.state;
  const badge = `<span class="badge ${reason}">${e(issue.state === "open" ? s.open : reason === "not_planned" ? s.notPlanned : s.closed)}</span>`;
  const head = `<header class="issue-head">
  <h1>${e(issue.title)} <span class="number">#${issue.number}</span></h1>
  <div class="toolbar">${badge}
    <span class="muted">${e(s.openedBy)} <strong>${e(issue.author)}</strong> ${time(issue.createdAt)} · ${issue.comments} ${e(s.comments)}</span>
    <button class="link" data-action="copyLink">${e(s.copyLink)}</button>
    <button class="link" data-action="openOnGitHub">${e(s.openOnGitHub)}</button>
    <button data-action="refresh">⟳ ${e(s.refresh)}</button>
  </div>
</header>`;
  const body = `<article class="comment">
  <header><strong>${e(issue.author)}</strong> ${time(issue.createdAt)}</header>
  <div class="markdown-body">${issue.bodyHtml ? sanitizeHtml(issue.bodyHtml) : `<p class="muted">${e(s.noDescription)}</p>`}</div>
</article>`;
  const timeline = data.timeline.map((event) => eventLine(event, s)).join("\n");
  const projects = data.projects
    ? data.projects.projects.length > 0
      ? data.projects.projects
          .map((project) => {
            const name = safeUrl("href", project.url) ? `<a href="${e(project.url)}">${e(project.title)}</a>` : e(project.title);
            return `<div>${name}${project.status ? ` <span class="muted">· ${e(project.status)}</span>` : ""}</div>`;
          })
          .join("")
      : none(s)
    : `<span class="muted">${e(s.projectsNeedScope)}</span>`;
  const subIssues = data.projects?.subIssues
    ? `<section><h3>${e(s.subIssues)}</h3><div>${data.projects.subIssues.completed} / ${data.projects.subIssues.total}</div></section>`
    : "";
  const parent = data.projects?.parent
    ? `<section><h3>${e(s.parentIssue)}</h3><div><button class="link" data-action="openIssue" data-value="${data.projects.parent.number}">#${data.projects.parent.number} ${e(data.projects.parent.title)}</button></div></section>`
    : "";
  const todos =
    data.todos.length > 0
      ? `<section><h3>${e(s.todosHere)}</h3>${data.todos
          .map((todo) => `<div><button class="link" data-action="openTodo" data-value="${e(todo.id)}">${e(todo.label)}</button> <span class="muted">${e(todo.where)}</span></div>`)
          .join("")}</section>`
      : "";
  const side = `<aside class="side">
  <section><h3>${e(s.assignees)}</h3>${issue.assignees.length > 0 ? issue.assignees.map((login) => `<div>${e(login)}</div>`).join("") : none(s)}</section>
  <section><h3>${e(s.labels)}</h3>${issue.labels.length > 0 ? issue.labels.map(labelChip).join("") : none(s)}</section>
  <section><h3>${e(s.projects)}</h3>${projects}</section>
  <section><h3>${e(s.milestone)}</h3>${issue.milestone ? e(issue.milestone) : none(s)}</section>
  ${subIssues}${parent}${todos}
</aside>`;
  return `${head}<div class="layout"><main>${body}${timeline}</main>${side}</div>`;
};

/** A short page for loading, sign-in and errors, with one button. */
export const renderMessage = (message: string, button: { action: string; label: string } | undefined, error = false): string =>
  `<p class="${error ? "error" : "muted"}">${e(message)}</p>${button ? `<button data-action="${e(button.action)}">${e(button.label)}</button>` : ""}`;
