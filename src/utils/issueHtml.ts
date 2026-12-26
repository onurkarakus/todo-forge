/**
 * HTML for the issue view. Pure, so it is tested without VS Code.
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
    // The page's own buttons are found by data attributes and ids, so a body may not carry them.
    if (attr.startsWith("data-") || ((attr === "id" || attr === "name") && !value.startsWith("user-content-"))) {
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
button.primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button.primary:hover { background: var(--vscode-button-hoverBackground); }
button:disabled { opacity: .5; cursor: default; }
textarea { box-sizing: border-box; width: 100%; min-height: 110px; resize: vertical; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 3px; padding: 6px 8px; }
textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
.composer { margin: 16px 0; }
.composer .toolbar { justify-content: flex-end; }
.hidden { display: none; }
/* Project board */
.tabs button[aria-selected="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
input[type="search"] { font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 3px; padding: 3px 6px; min-width: 260px; }
input[type="search"]:focus { outline: 1px solid var(--vscode-focusBorder); }
.columns { display: flex; gap: 12px; overflow-x: auto; align-items: flex-start; padding-bottom: 8px; }
.column { min-width: 240px; max-width: 300px; flex: 1 0 240px; background: var(--vscode-sideBar-background, rgba(128,128,128,.06)); border: 1px solid var(--vscode-panel-border); border-radius: 6px; }
.column > h3 { margin: 0; padding: 8px 10px; font-size: 13px; display: flex; justify-content: space-between; }
.count { color: var(--vscode-descriptionForeground); font-weight: 400; }
.card { background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); border-radius: 6px; margin: 6px 8px; padding: 6px 8px; cursor: pointer; }
.card:hover, .card:focus { border-color: var(--vscode-focusBorder); outline: none; }
.card .meta { font-size: 12px; color: var(--vscode-descriptionForeground); }
.card .badge, tr.item .badge { font-size: 11px; padding: 0 6px; }
.badge.draft { background: #6e7781; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); vertical-align: top; }
tr.item { cursor: pointer; } tr.item:hover, tr.item:focus { background: var(--vscode-list-hoverBackground); outline: none; }
tr.group th { background: var(--vscode-sideBarSectionHeader-background, rgba(128,128,128,.1)); }
select { font: inherit; color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border)); border-radius: 3px; padding: 2px 4px; }
.timeline { position: relative; }
.chart { position: relative; margin-left: 260px; height: 22px; }
.months { position: relative; height: 22px; border-bottom: 1px solid var(--vscode-panel-border); }
.month { position: absolute; top: 0; font-size: 12px; color: var(--vscode-descriptionForeground); border-left: 1px solid var(--vscode-panel-border); padding-left: 4px; box-sizing: border-box; overflow: hidden; white-space: nowrap; }
.trow { display: grid; grid-template-columns: 260px 1fr; align-items: center; min-height: 28px; border-bottom: 1px solid var(--vscode-panel-border); }
.trow .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 8px; cursor: pointer; }
.track { position: relative; height: 18px; }
.bar { position: absolute; top: 2px; height: 14px; border-radius: 7px; background: var(--vscode-charts-blue, #3794ff); cursor: pointer; min-width: 6px; }
.bar.closed, .bar.merged { background: var(--vscode-charts-purple, #8250df); } .bar.single { width: 10px; margin-left: -5px; }
.today-line { position: absolute; top: 0; bottom: 0; width: 0; border-left: 2px solid var(--vscode-charts-red, #f14c4c); pointer-events: none; z-index: 1; }
.today-line span { position: absolute; top: 0; left: 4px; font-size: 11px; color: var(--vscode-charts-red, #f14c4c); }
.tgroup { font-weight: 600; padding: 10px 0 4px; }
.tbody { position: relative; }
.overlay { position: absolute; top: 0; bottom: 0; left: 260px; right: 0; pointer-events: none; }
.banner { border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground)); border-radius: 4px; padding: 6px 10px; margin: 8px 0; }
`;

/**
 * The view's only script: paints label colors, shows and hides the editors,
 * and sends button clicks (with a text box's text) to the extension. While a
 * change is on its way every button is off, so a comment is never sent twice.
 */
const SCRIPT = `
const vscode = acquireVsCodeApi();
const paint = () => {
  for (const el of document.querySelectorAll('[data-bg]')) { el.style.backgroundColor = '#' + el.dataset.bg; el.style.color = el.dataset.fg; }
  for (const el of document.querySelectorAll('[data-left]')) { el.style.left = el.dataset.left + '%'; }
  for (const el of document.querySelectorAll('[data-width]')) { el.style.width = el.dataset.width + '%'; }
};
paint();
const setBusy = (busy) => { for (const button of document.querySelectorAll('button')) { button.disabled = busy; } };
document.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target || target.disabled) { return; }
  event.preventDefault();
  if (target.dataset.action === 'toggle') {
    const parts = target.dataset.value.split(' ').map((id) => document.getElementById(id)).filter(Boolean);
    for (const part of parts) { part.classList.toggle('hidden'); }
    parts.find((part) => !part.classList.contains('hidden'))?.querySelector('textarea')?.focus();
    return;
  }
  const input = target.dataset.input ? document.getElementById(target.dataset.input) : undefined;
  if (input && target.dataset.action === 'comment' && !input.value.trim()) { input.focus(); return; }
  if (target.dataset.send !== 'local') { setBusy(true); }
  vscode.postMessage({ type: target.dataset.action, value: target.dataset.value, text: input ? input.value : undefined });
});
document.addEventListener('change', (event) => {
  if (event.target.id === 'group') { vscode.postMessage({ type: 'group', value: event.target.value }); }
});
let filterTimer;
document.addEventListener('input', (event) => {
  if (event.target.id !== 'filter') { return; }
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => vscode.postMessage({ type: 'filter', text: event.target.value }), 150);
});
document.addEventListener('keydown', (event) => {
  const item = event.target.closest('[tabindex][data-action]');
  if (item && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); item.click(); return; }
  const box = event.target.closest('textarea[data-submit]');
  if (box && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); document.getElementById(box.dataset.submit)?.click(); }
});
window.addEventListener('message', (event) => {
  const message = event.data || {};
  if (message.type === 'busy') { setBusy(Boolean(message.value)); }
  // The board's items again after a filter, without redrawing the toolbar and losing the cursor.
  if (message.type === 'content') { const root = document.getElementById('root'); if (root) { root.innerHTML = message.html; paint(); } }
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
  /** Shows the buttons that change the issue. */
  editable?: boolean;
  /** A change that failed, shown above the issue. */
  error?: string;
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
  const editable = data.editable === true;
  const pencil = (action: string, label: string): string =>
    editable ? ` <button class="link" data-action="${action}" title="${e(label)}" aria-label="${e(label)}">✎</button>` : "";
  const reason = issue.state === "closed" && issue.stateReason === "not_planned" ? "not_planned" : issue.state;
  const badge = `<span class="badge ${reason}">${e(issue.state === "open" ? s.open : reason === "not_planned" ? s.notPlanned : s.closed)}</span>`;
  const head = `<header class="issue-head">
  <h1>${e(issue.title)} <span class="number">#${issue.number}</span></h1>
  <div class="toolbar">${badge}
    <span class="muted">${e(s.openedBy)} <strong>${e(issue.author)}</strong> ${time(issue.createdAt)} · ${issue.comments} ${e(s.comments)}</span>
    ${editable ? `<button class="link" data-action="editTitle">✎ ${e(s.editTitle)}</button>` : ""}
    <button class="link" data-action="copyLink">${e(s.copyLink)}</button>
    <button class="link" data-action="openOnGitHub">${e(s.openOnGitHub)}</button>
    <button data-action="refresh">⟳ ${e(s.refresh)}</button>
  </div>
</header>`;
  const bodyEditor = editable
    ? `<div id="body-edit" class="hidden"><div class="composer">
    <textarea id="body-text" data-submit="save-body" aria-label="${e(s.description)}">${e(issue.body)}</textarea>
    <div class="toolbar"><button data-action="toggle" data-send="local" data-value="body-view body-edit">${e(s.cancel)}</button><button class="primary" id="save-body" data-action="saveBody" data-input="body-text">${e(s.save)}</button></div>
  </div></div>`
    : "";
  const body = `<article class="comment">
  <header><strong>${e(issue.author)}</strong> ${time(issue.createdAt)}${editable ? ` <button class="link" data-action="toggle" data-send="local" data-value="body-view body-edit">${e(s.edit)}</button>` : ""}</header>
  <div id="body-view" class="markdown-body">${issue.bodyHtml ? sanitizeHtml(issue.bodyHtml) : `<p class="muted">${e(s.noDescription)}</p>`}</div>
  ${bodyEditor}
</article>`;
  const stateButtons =
    issue.state === "open"
      ? `<button data-action="setState" data-value="not_planned">${e(s.closeNotPlanned)}</button><button data-action="setState" data-value="closed">${e(s.closeIssue)}</button>`
      : `<button data-action="setState" data-value="open">${e(s.reopenIssue)}</button>`;
  const composer = editable
    ? `<div class="composer">
  <textarea id="comment-text" data-submit="send-comment" placeholder="${e(s.commentPlaceholder)}" aria-label="${e(s.comment)}"></textarea>
  <div class="toolbar">${stateButtons}<button class="primary" id="send-comment" data-action="comment" data-input="comment-text">${e(s.comment)}</button></div>
</div>`
    : "";
  const error = data.error ? `<div class="banner error" role="alert">${e(data.error)}</div>` : "";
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
  <section><h3>${e(s.assignees)}${pencil("editAssignees", s.editAssignees ?? "")}</h3>${issue.assignees.length > 0 ? issue.assignees.map((login) => `<div>${e(login)}</div>`).join("") : none(s)}</section>
  <section><h3>${e(s.labels)}${pencil("editLabels", s.editLabels ?? "")}</h3>${issue.labels.length > 0 ? issue.labels.map(labelChip).join("") : none(s)}</section>
  <section><h3>${e(s.projects)}</h3>${projects}</section>
  <section><h3>${e(s.milestone)}${pencil("editMilestone", s.editMilestone ?? "")}</h3>${issue.milestone ? e(issue.milestone) : none(s)}</section>
  ${subIssues}${parent}${todos}
</aside>`;
  return `${head}${error}<div class="layout"><main>${body}${timeline}${composer}</main>${side}</div>`;
};

/** A short page for loading, sign-in and errors, with one button. */
export const renderMessage = (message: string, button: { action: string; label: string } | undefined, error = false): string =>
  `<p class="${error ? "error" : "muted"}">${e(message)}</p>${button ? `<button data-action="${e(button.action)}">${e(button.label)}</button>` : ""}`;
