/**
 * HTML for the project board: columns or a table, with a filter. Pure and
 * tested; every text from GitHub is escaped, and the page is drawn with the
 * issue view's shell, so the same content policy applies.
 */

import type { BoardGroup, BoardViewKind } from "./board";
import type { BoardItem } from "./githubApi";
import { escapeHtml as e, labelChip, type Strings } from "./issueHtml";

export interface BoardViewData {
  title: string;
  url: string;
  view: BoardViewKind;
  filter: string;
  /** The field the columns and the table's groups come from; undefined for one group. */
  groupBy?: string;
  groups: BoardGroup[];
  /** Project fields shown as table columns. */
  columns: string[];
  total: number;
  shown: number;
  truncated: boolean;
  error?: string;
}

const itemTitle = (item: BoardItem): string => `${e(item.title)}${item.number === undefined ? "" : ` <span class="muted">#${item.number}</span>`}`;

const groupName = (group: BoardGroup, data: BoardViewData, s: Strings): string =>
  group.empty ? (s.noValue ?? "").replace("{0}", data.groupBy ?? "") : group.name || (s.allItems ?? "");

/** Issues open in the issue view, pull requests on GitHub; a draft opens nothing. */
const openAttrs = (item: BoardItem): string =>
  item.number !== undefined && !item.isPullRequest && item.repository
    ? `data-action="open" data-value="${e(item.repository)}#${item.number}" tabindex="0"`
    : item.url
      ? `data-action="openUrl" data-value="${e(item.url)}" tabindex="0"`
      : "";

const stateBadge = (item: BoardItem, s: Strings): string => `<span class="badge ${item.state}">${e(s[item.state] ?? item.state)}</span>`;

const card = (item: BoardItem, s: Strings): string => {
  const labels = item.labels.slice(0, 4).map(labelChip).join("");
  const meta = [item.repository, item.assignees.join(", ")].filter(Boolean).map(e).join(" · ");
  return `<div class="card" ${openAttrs(item)}><div>${stateBadge(item, s)} ${itemTitle(item)}</div>${labels ? `<div>${labels}</div>` : ""}${meta ? `<div class="meta">${meta}</div>` : ""}</div>`;
};

const renderColumns = (data: BoardViewData, s: Strings): string =>
  `<div class="columns">${data.groups
    .map(
      (group) =>
        `<section class="column"><h3><span>${e(groupName(group, data, s))}</span><span class="count">${group.items.length}</span></h3>${group.items.map((item) => card(item, s)).join("")}</section>`,
    )
    .join("")}</div>`;

const renderTable = (data: BoardViewData, s: Strings): string => {
  const width = data.columns.length + 3;
  const head = `<tr><th>${e(s.title ?? "")}</th><th>${e(s.assignees ?? "")}</th>${data.columns.map((column) => `<th>${e(column)}</th>`).join("")}<th>${e(s.labels ?? "")}</th></tr>`;
  const rows = data.groups
    .map((group) => {
      const title = data.groupBy ? `<tr class="group"><th colspan="${width}">${e(groupName(group, data, s))} <span class="count">${group.items.length}</span></th></tr>` : "";
      const items = group.items
        .map(
          (item) =>
            `<tr class="item" ${openAttrs(item)}><td>${stateBadge(item, s)} ${itemTitle(item)}</td><td>${e(item.assignees.join(", "))}</td>${data.columns
              .map((column) => `<td>${e(item.fields[column] ?? "")}</td>`)
              .join("")}<td>${item.labels.map(labelChip).join("")}</td></tr>`,
        )
        .join("");
      return title + items;
    })
    .join("");
  return `<table><thead>${head}</thead><tbody>${rows}</tbody></table>`;
};

/** What changes with the filter: the count line and the columns or the table. */
export const renderBoardContent = (data: BoardViewData, s: Strings): string => {
  const error = data.error ? `<div class="banner error" role="alert">${e(data.error)}</div>` : "";
  const count = (s.showing ?? "").replace("{0}", String(data.shown)).replace("{1}", String(data.total));
  const status = `<p class="muted">${e(count)}${data.truncated ? ` · ${e(s.truncated ?? "")}` : ""}</p>`;
  const content = data.shown === 0 && data.total > 0 ? `<p class="muted">${e(s.nothingMatches ?? "")}</p>` : data.view === "board" ? renderColumns(data, s) : renderTable(data, s);
  return `${error}${status}${content}`;
};

export const renderBoardPage = (data: BoardViewData, s: Strings): string => {
  const tab = (view: BoardViewKind, label: string): string =>
    `<button data-action="tab" data-value="${view}" aria-selected="${data.view === view}">${e(label)}</button>`;
  return `<header class="issue-head"><h1>${e(data.title)}</h1>
<div class="toolbar tabs" role="toolbar">${tab("board", s.board ?? "")}${tab("table", s.table ?? "")}
  <input id="filter" type="search" value="${e(data.filter)}" placeholder="${e(s.filterPlaceholder ?? "")}" aria-label="${e(s.filter ?? "")}">
  <button data-action="refresh">⟳ ${e(s.refresh ?? "")}</button>
  ${data.url ? `<button class="link" data-action="openUrl" data-value="${e(data.url)}">${e(s.openOnGitHub ?? "")}</button>` : ""}
</div></header>
<div id="root">${renderBoardContent(data, s)}</div>`;
};
