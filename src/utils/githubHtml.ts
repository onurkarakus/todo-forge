/**
 * HTML for the in-editor issue view and the project board. Pure, so it is
 * tested without VS Code. Issue and comment bodies are GitHub's own rendered
 * HTML (GitHub sanitizes it); the page's CSP allows no script but ours, so
 * nothing inside a body can run.
 */

import { escapeHtml } from "../insights/render";
import type { BoardGroup, BoardViewKind, TimelineModel } from "./board";
import type { BoardItem, IssueDetail, IssueLabel, IssueProjectInfo, TimelineEvent } from "./githubApi";

export type Strings = Record<string, string>;

const e = escapeHtml;

/** Black or white text, whichever reads better on a label color. */
export const labelTextColor = (hex: string): string => {
  const value = /^[0-9a-f]{6}$/i.test(hex) ? hex : "808080";
  const [r, g, b] = [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16) / 255);
  const lum = 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
  return lum > 0.55 ? "#1f2328" : "#ffffff";
};

const safeColor = (hex: string): string => (/^[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : "808080");

export const labelChip = (label: IssueLabel): string =>
  `<span class="label" data-bg="${safeColor(label.color)}" data-fg="${labelTextColor(label.color)}">${e(label.name)}</span>`;

const time = (iso: string): string => (iso ? `<time datetime="${e(iso)}">${e(iso.slice(0, 10))}</time>` : "");

const STYLE = `
:root { color-scheme: light dark; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 20px 24px; line-height: 1.5; }
a { color: var(--vscode-textLink-foreground); }
button { font: inherit; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid transparent; border-radius: 3px; padding: 3px 10px; cursor: pointer; }
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button.primary:hover { background: var(--vscode-button-hoverBackground); }
button.link { background: none; border: none; color: var(--vscode-textLink-foreground); padding: 0 4px; }
button:disabled { opacity: .6; cursor: default; }
textarea, input, select { font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); border-radius: 3px; padding: 4px 6px; }
textarea { width: 100%; box-sizing: border-box; min-height: 90px; resize: vertical; font-family: var(--vscode-editor-font-family); }
.muted { color: var(--vscode-descriptionForeground); }
.label { display: inline-block; border-radius: 10px; padding: 0 8px; margin: 0 4px 4px 0; font-size: 12px; font-weight: 600; }
.badge { display: inline-block; border-radius: 12px; padding: 2px 10px; font-size: 12px; font-weight: 600; color: #fff; }
.badge.open { background: #1f883d; } .badge.closed { background: #8250df; } .badge.draft { background: #6e7781; } .badge.merged { background: #8250df; }
.error { color: var(--vscode-errorForeground); }
.toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 12px 0; }
.markdown-body img { max-width: 100%; }
.markdown-body pre { background: var(--vscode-textCodeBlock-background); padding: 8px; overflow: auto; }
.markdown-body code { font-family: var(--vscode-editor-font-family); }
/* Issue view */
.issue-head h1 { font-size: 1.6em; font-weight: 400; margin: 16px 0 4px; }
.issue-head .number { color: var(--vscode-descriptionForeground); }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 240px; gap: 24px; }
@media (max-width: 720px) { .layout { grid-template-columns: 1fr; } }
.event { border-left: 2px solid var(--vscode-panel-border); padding: 4px 0 8px 12px; margin-left: 8px; }
.comment { border: 1px solid var(--vscode-panel-border); border-radius: 6px; margin: 12px 0; }
.comment > header { background: var(--vscode-sideBarSectionHeader-background, rgba(128,128,128,.1)); padding: 6px 12px; border-bottom: 1px solid var(--vscode-panel-border); }
.comment > .markdown-body { padding: 4px 12px; }
.side section { border-bottom: 1px solid var(--vscode-panel-border); padding: 8px 0 12px; }
.side h3 { font-size: 12px; margin: 0 0 6px; display: flex; justify-content: space-between; color: var(--vscode-descriptionForeground); }
.composer { margin-top: 16px; }
.hidden { display: none; }
/* Board */
.columns { display: flex; gap: 12px; overflow-x: auto; align-items: flex-start; padding-bottom: 8px; }
.column { min-width: 240px; max-width: 300px; flex: 1 0 240px; background: var(--vscode-sideBar-background, rgba(128,128,128,.06)); border: 1px solid var(--vscode-panel-border); border-radius: 6px; }
.column > h3 { margin: 0; padding: 8px 10px; font-size: 13px; display: flex; justify-content: space-between; }
.count { color: var(--vscode-descriptionForeground); font-weight: 400; }
.card { background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); border-radius: 6px; margin: 6px 8px; padding: 6px 8px; cursor: pointer; }
.card:hover, .card:focus { border-color: var(--vscode-focusBorder); outline: none; }
.card .meta { font-size: 12px; color: var(--vscode-descriptionForeground); }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); vertical-align: top; }
tr.item { cursor: pointer; } tr.item:hover { background: var(--vscode-list-hoverBackground); }
tr.group th { background: var(--vscode-sideBarSectionHeader-background, rgba(128,128,128,.1)); }
.tabs button[aria-selected="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
.timeline { position: relative; }
.months { position: relative; height: 22px; border-bottom: 1px solid var(--vscode-panel-border); }
.month { position: absolute; top: 0; font-size: 12px; color: var(--vscode-descriptionForeground); border-left: 1px solid var(--vscode-panel-border); padding-left: 4px; box-sizing: border-box; overflow: hidden; white-space: nowrap; }
.trow { display: grid; grid-template-columns: 260px 1fr; align-items: center; min-height: 28px; border-bottom: 1px solid var(--vscode-panel-border); }
.trow .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 8px; cursor: pointer; }
.track { position: relative; height: 18px; }
.bar { position: absolute; top: 2px; height: 14px; border-radius: 7px; background: var(--vscode-charts-blue, #3794ff); cursor: pointer; min-width: 6px; }
.bar.closed { background: var(--vscode-charts-purple, #8250df); } .bar.single { width: 10px; }
.today { position: absolute; top: 0; bottom: 0; width: 0; border-left: 2px solid var(--vscode-charts-red, #f14c4c); pointer-events: none; }
.today span { position: absolute; top: -2px; left: 4px; font-size: 11px; color: var(--vscode-charts-red, #f14c4c); }
.tgroup { font-weight: 600; padding: 8px 0 4px; }
.chart { position: relative; margin-left: 260px; }
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
const paint = () => {
  for (const el of document.querySelectorAll('[data-bg]')) { el.style.backgroundColor = '#' + el.dataset.bg; el.style.color = el.dataset.fg; }
  for (const el of document.querySelectorAll('[data-left]')) { el.style.left = el.dataset.left + '%'; }
  for (const el of document.querySelectorAll('[data-width]')) { el.style.width = el.dataset.width + '%'; }
};
const valueOf = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
document.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) { return; }
  event.preventDefault();
  const action = target.dataset.action;
  if (action === 'toggle') {
    for (const id of target.dataset.value.split(' ')) { document.getElementById(id)?.classList.toggle('hidden'); }
    return;
  }
  const message = { type: action, value: target.dataset.value };
  if (target.dataset.input) { message.text = valueOf(target.dataset.input); }
  if (action === 'tab') { message.view = target.dataset.value; }
  vscode.postMessage(message);
});
document.addEventListener('keydown', (event) => {
  const card = event.target.closest && event.target.closest('[data-action="open"]');
  if (card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); card.click(); return; }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    const submit = event.target.dataset && event.target.dataset.submit;
    if (submit) { event.preventDefault(); document.getElementById(submit)?.click(); }
  }
});
let filterTimer;
document.addEventListener('input', (event) => {
  if (event.target.id === 'filter') {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => vscode.postMessage({ type: 'filter', text: event.target.value }), 150);
  }
});
document.addEventListener('change', (event) => {
  if (event.target.id === 'group') { vscode.postMessage({ type: 'group', value: event.target.value }); }
});
window.addEventListener('message', (event) => {
  const message = event.data;
  if (message.type === 'html') {
    const root = document.getElementById(message.target || 'root');
    if (root) { root.innerHTML = message.html; paint(); }
  }
  if (message.type === 'busy') {
    for (const el of document.querySelectorAll('button')) { el.disabled = message.value; }
  }
});
paint();
`;

export const pageShell = (options: { nonce: string; cspSource: string; title: string; body: string }): string => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data: ${options.cspSource}; style-src 'nonce-${options.nonce}'; script-src 'nonce-${options.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${e(options.title)}</title>
<style nonce="${options.nonce}">${STYLE}</style>
</head>
<body>
${options.body}
<script nonce="${options.nonce}">${SCRIPT}</script>
</body>
</html>`;

// ---- Issue view ---------------------------------------------------------------

export interface IssueViewData {
  repository: string;
  issue: IssueDetail;
  timeline: TimelineEvent[];
  projects?: IssueProjectInfo;
  /** TODOs in this workspace that carry the issue number. */
  todos: { label: string; where: string; id: string }[];
  error?: string;
}

const eventLine = (event: TimelineEvent, s: Strings): string => {
  const who = event.actor ? `<strong>${e(event.actor)}</strong> ` : "";
  const when = ` <span class="muted">${time(event.createdAt)}</span>`;
  switch (event.kind) {
    case "commented":
      return `<article class="comment"><header>${who}<span class="muted">${e(s.commented)}</span>${when}</header><div class="markdown-body">${event.bodyHtml ?? ""}</div></article>`;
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
      const kind = source.isPullRequest ? s.pullRequest : s.issue;
      return `<div class="event">${who}${e(s.mentioned)} ${e(kind)} <a href="${e(source.url)}">${e(source.repository)}#${source.number} ${e(source.title)}</a> <span class="badge ${source.state === "merged" ? "merged" : source.state === "closed" ? "closed" : "open"}">${e(source.state)}</span>${when}</div>`;
    }
    default:
      return "";
  }
};

export const renderIssueBody = (data: IssueViewData, s: Strings): string => {
  const { issue } = data;
  const stateBadge = `<span class="badge ${issue.state}">${e(issue.state === "open" ? s.open : s.closed)}</span>`;
  const head = `<header class="issue-head">
  <h1 id="title-text">${e(issue.title)} <span class="number">#${issue.number}</span></h1>
  <div class="toolbar">${stateBadge}
    <span class="muted">${e(s.openedBy)} <strong>${e(issue.author)}</strong> ${time(issue.createdAt)} · ${issue.comments} ${e(s.comments)}</span>
    <button class="link" data-action="editTitle" title="${e(s.editTitle)}">✎ ${e(s.editTitle)}</button>
    <button class="link" data-action="copyLink">${e(s.copyLink)}</button>
    <button class="link" data-action="openOnGitHub">${e(s.openOnGitHub)}</button>
    <button data-action="refresh" title="${e(s.refresh)}">⟳ ${e(s.refresh)}</button>
  </div>
</header>`;
  const error = data.error ? `<p class="error">${e(data.error)}</p>` : "";
  const body = `<article class="comment">
  <header><strong>${e(issue.author)}</strong> ${time(issue.createdAt)}
    <button class="link" data-action="toggle" data-value="body-view body-edit">✎ ${e(s.edit)}</button></header>
  <div id="body-view" class="markdown-body">${issue.bodyHtml || `<p class="muted">${e(s.noDescription)}</p>`}</div>
  <div id="body-edit" class="hidden"><div class="composer">
    <textarea id="body-text" data-submit="save-body">${e(issue.body)}</textarea>
    <div class="toolbar"><button class="primary" id="save-body" data-action="saveBody" data-input="body-text">${e(s.save)}</button>
    <button data-action="toggle" data-value="body-view body-edit">${e(s.cancel)}</button></div></div></div>
</article>`;
  const timeline = data.timeline.map((event) => eventLine(event, s)).join("\n");
  const stateButton = issue.state === "open"
    ? `<button data-action="setState" data-value="closed">${e(s.closeIssue)}</button><button data-action="setState" data-value="not_planned">${e(s.closeNotPlanned)}</button>`
    : `<button data-action="setState" data-value="open">${e(s.reopenIssue)}</button>`;
  const composer = `<div class="composer">
  <textarea id="comment-text" placeholder="${e(s.commentPlaceholder)}" data-submit="send-comment"></textarea>
  <div class="toolbar"><button class="primary" id="send-comment" data-action="comment" data-input="comment-text">${e(s.comment)}</button>${stateButton}</div>
</div>`;
  const assignees = issue.assignees.length > 0 ? issue.assignees.map((login) => `<div>${e(login)}</div>`).join("") : `<span class="muted">${e(s.noneYet)}</span>`;
  const labels = issue.labels.length > 0 ? issue.labels.map(labelChip).join("") : `<span class="muted">${e(s.noneYet)}</span>`;
  const projects = data.projects?.projects.length
    ? data.projects.projects.map((project) => `<div><a href="${e(project.url)}">${e(project.title)}</a>${project.status ? ` <span class="muted">· ${e(project.status)}</span>` : ""}</div>`).join("")
    : `<span class="muted">${e(data.projects ? s.noneYet : s.projectsNeedScope)}</span>`;
  const subIssues = data.projects?.subIssues
    ? `<section><h3>${e(s.subIssues)}</h3><div>${data.projects.subIssues.completed} / ${data.projects.subIssues.total}</div></section>`
    : "";
  const parent = data.projects?.parent
    ? `<section><h3>${e(s.parentIssue)}</h3><div><button class="link" data-action="openIssue" data-value="${data.projects.parent.number}">#${data.projects.parent.number} ${e(data.projects.parent.title)}</button></div></section>`
    : "";
  const todos = data.todos.length > 0
    ? `<section><h3>${e(s.todosHere)}</h3>${data.todos.map((todo) => `<div><button class="link" data-action="openTodo" data-value="${e(todo.id)}">${e(todo.label)}</button> <span class="muted">${e(todo.where)}</span></div>`).join("")}</section>`
    : "";
  const side = `<aside class="side">
  <section><h3>${e(s.assignees)} <button class="link" data-action="editAssignees">✎</button></h3>${assignees}</section>
  <section><h3>${e(s.labels)} <button class="link" data-action="editLabels">✎</button></h3>${labels}</section>
  <section><h3>${e(s.projects)}</h3>${projects}</section>
  <section><h3>${e(s.milestone)} <button class="link" data-action="editMilestone">✎</button></h3>${issue.milestone ? e(issue.milestone.title) : `<span class="muted">${e(s.noneYet)}</span>`}</section>
  ${subIssues}${parent}${todos}
</aside>`;
  return `${head}${error}<div class="layout"><main>${body}${timeline}${composer}</main>${side}</div>`;
};

// ---- Project board ------------------------------------------------------------

export interface BoardViewData {
  title: string;
  url: string;
  view: BoardViewKind;
  filter: string;
  groupBy: string;
  groupChoices: string[];
  groups: BoardGroup[];
  /** Field names for table columns. */
  columns: string[];
  timeline?: TimelineModel;
  total: number;
  shown: number;
  truncated: boolean;
  error?: string;
}

const itemTitle = (item: BoardItem): string =>
  item.number === undefined ? e(item.title) : `${e(item.title)} <span class="muted">#${item.number}</span>`;

const groupName = (group: BoardGroup, data: BoardViewData, s: Strings): string =>
  group.empty ? s.noValue.replace("{0}", data.groupBy === "milestone" ? s.milestone : data.groupBy) : group.name || s.allItems;

const openAttrs = (item: BoardItem): string =>
  item.number !== undefined && !item.isPullRequest
    ? `data-action="open" data-value="${e(item.repository)}#${item.number}" tabindex="0"`
    : item.url
      ? `data-action="openUrl" data-value="${e(item.url)}" tabindex="0"`
      : "";

const card = (item: BoardItem): string => {
  const labels = item.labels.slice(0, 4).map(labelChip).join("");
  const meta = [item.repository, item.assignees.join(", ")].filter(Boolean).map(e).join(" · ");
  return `<div class="card" ${openAttrs(item)}><div><span class="badge ${item.state}">${e(item.state)}</span> ${itemTitle(item)}</div>${labels ? `<div>${labels}</div>` : ""}<div class="meta">${meta}</div></div>`;
};

const renderColumns = (data: BoardViewData, s: Strings): string =>
  `<div class="columns">${data.groups
    .map((group) => `<section class="column"><h3><span>${e(groupName(group, data, s))}</span><span class="count">${group.items.length}</span></h3>${group.items.map(card).join("")}</section>`)
    .join("")}</div>`;

const renderTable = (data: BoardViewData, s: Strings): string => {
  const head = `<tr><th>${e(s.title)}</th><th>${e(s.assignees)}</th>${data.columns.map((column) => `<th>${e(column)}</th>`).join("")}<th>${e(s.labels)}</th></tr>`;
  const rows = data.groups
    .map((group) => {
      const title = data.groupBy === "none" ? "" : `<tr class="group"><th colspan="${data.columns.length + 3}">${e(groupName(group, data, s))} <span class="count">${group.items.length}</span></th></tr>`;
      const items = group.items
        .map((item) => `<tr class="item" ${openAttrs(item)}><td>${itemTitle(item)}</td><td>${e(item.assignees.join(", "))}</td>${data.columns.map((column) => `<td>${e(item.fields[column] ?? "")}</td>`).join("")}<td>${item.labels.map(labelChip).join("")}</td></tr>`)
        .join("");
      return title + items;
    })
    .join("");
  return `<table><thead>${head}</thead><tbody>${rows}</tbody></table>`;
};

const renderTimeline = (data: BoardViewData, s: Strings): string => {
  const model = data.timeline;
  if (!model || (model.rows.length === 0 && model.undated.length === 0)) {
    return `<p class="muted">${e(s.noDates)}</p>`;
  }
  const visible = new Set(data.groups.flatMap((group) => group.items.map((item) => item.id)));
  const rowsFor = (ids: Set<string>): string =>
    model.rows
      .filter((row) => ids.has(row.item.id))
      .map(
        (row) => `<div class="trow"><div class="name" ${openAttrs(row.item)} title="${e(row.item.title)}">${itemTitle(row.item)}</div><div class="track"><span class="bar ${row.item.state === "open" ? "" : "closed"} ${row.single ? "single" : ""}" data-left="${row.left}" ${row.single ? "" : `data-width="${row.width}"`} title="${e(`${row.start} → ${row.end}`)}" ${openAttrs(row.item)}></span></div></div>`,
      )
      .join("");
  const groups = data.groupBy === "none"
    ? rowsFor(visible)
    : data.groups.map((group) => `<div class="tgroup">${e(groupName(group, data, s))} <span class="count">${group.items.length}</span></div>${rowsFor(new Set(group.items.map((item) => item.id)))}`).join("");
  const months = model.months.map((month) => `<span class="month" data-left="${month.left}" data-width="${month.width}">${e(month.label)}</span>`).join("");
  const today = model.today === undefined ? "" : `<span class="today" data-left="${model.today}"><span>${e(s.today)}</span></span>`;
  const fields = [model.startField, model.endField].filter(Boolean).map((name) => e(String(name).replace(/:start$|:end$/, ""))).join(" → ");
  const undated = model.undated.filter((item) => visible.has(item.id));
  return `<p class="muted">${e(s.datesFrom)} ${fields}</p>
<div class="timeline"><div class="chart"><div class="months">${months}</div>${today}</div>${groups}</div>
${undated.length > 0 ? `<p class="muted">${e(s.undated)}: ${undated.length}</p>` : ""}`;
};

export const renderBoardContent = (data: BoardViewData, s: Strings): string => {
  const status = `<p class="muted">${e(s.showing)} ${data.shown} / ${data.total}${data.truncated ? ` · ${e(s.truncated)}` : ""}</p>`;
  const error = data.error ? `<p class="error">${e(data.error)}</p>` : "";
  const content = data.view === "board" ? renderColumns(data, s) : data.view === "table" ? renderTable(data, s) : renderTimeline(data, s);
  return `${error}${status}${content}`;
};

export const renderBoardPage = (data: BoardViewData, s: Strings): string => {
  const tab = (view: BoardViewKind, label: string): string =>
    `<button data-action="tab" data-value="${view}" aria-selected="${data.view === view}">${e(label)}</button>`;
  const options = data.groupChoices
    .map((choice) => `<option value="${e(choice)}" ${choice === data.groupBy ? "selected" : ""}>${e(choice === "none" ? s.noGrouping : choice === "milestone" ? s.milestone : choice)}</option>`)
    .join("");
  return `<header class="issue-head"><h1>${e(data.title)}</h1>
<div class="toolbar tabs">${tab("board", s.board)}${tab("table", s.table)}${tab("timeline", s.timelineView)}
  <input id="filter" type="search" size="36" value="${e(data.filter)}" placeholder="${e(s.filterPlaceholder)}" aria-label="${e(s.filter)}">
  <label>${e(s.groupBy)} <select id="group">${options}</select></label>
  <button data-action="refresh">⟳ ${e(s.refresh)}</button>
  ${data.url ? `<button class="link" data-action="openUrl" data-value="${e(data.url)}">${e(s.openOnGitHub)}</button>` : ""}
</div></header>
<div id="root">${renderBoardContent(data, s)}</div>`;
};
