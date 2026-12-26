# GitHub issues from TODOs (design note)

Requested in [#2](https://github.com/onurkarakus/todo-forge/issues/2).

TodoForge stays **offline by default. No account needed. No telemetry.** Everything in this note that talks to GitHub is opt-in: it runs only with `todoforge.github.mode` set to `api`, in a trusted workspace.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `todoforge.github.mode` | `browser` | `browser`: **Create GitHub Issue…** opens GitHub's filled "New issue" form, exactly as in 1.6. `api`: TodoForge creates, syncs and shows issues with your VS Code GitHub sign-in. |
| `todoforge.github.repository` | `""` | Empty uses the folder's `origin` (or `upstream`) GitHub remote; `owner/repo`, or `https://host/owner/repo` for GitHub Enterprise. |
| `todoforge.github.labels` | `[]` | Labels added to every new issue. |
| `todoforge.github.project` | `""` | `owner/number` of a GitHub project new issues go into, and the project **Open GitHub Project Board** shows. |
| `todoforge.github.statusMode` | `marker` | `marker` writes `TODO(~done)`; `tag` changes the tag itself (`TODO` → `DONE`). |
| `todoforge.github.statusTag` | `{"closeIssue": "done", "reopenIssue": "todo"}` | The status that means "closed" (both ways) and the one a reopened issue gets. `uncloseIssue` is read as an older name for `reopenIssue`. |
| `todoforge.github.writeStatusToComment` | `true` | `false` shows a status that came from GitHub in the tree and hover only; the file is not changed. |
| `todoforge.github.autoSync` | `true` | `false` syncs only on **Sync GitHub Issue Status**. |
| `todoforge.highlighting.statusStyles` | `{"done": {"strikethrough": true, "opacity": 0.6}}` | Look of each status in the editor: `strikethrough`, `opacity`, `color` (a color or a theme color id), `italic`. |

`todoforge.github.mode` and `todoforge.github.repository` are ignored in Restricted Mode when they come from the workspace, and `api` mode is not used in untrusted workspaces at all: **Create GitHub Issue…** falls back to the browser form there.

## Decisions

The request left some points open; these are the choices made (2026-12-14):

1. The draft is `NewIssue.md` (the name the GitHub Pull Requests extension uses), a temporary file that is deleted after **Create Issue** or when its tab closes.
2. Setting names stay lower case, like the existing ones: `todoforge.github.*`.
3. Status lives in the comment as a marker (`~done`) by default; `statusMode: tag` changes the tag instead.
4. Statuses are `~todo`, `~backlog`, `~doing`, `~done`. A reopened issue makes its TODO `~todo`.
5. Sync is two-way and covers only open/closed, plus the first assignee and the project's due date. Everything else stays on GitHub, because every synced field rewrites source files.
6. Two different "status" values exist. The issue's open/closed state is synced. The project's **Status** field is set once when the issue is created (from the TODO's `~status`: backlog → Backlog, doing → In Progress, done → Done, otherwise Backlog when the project has it) and shown in the views, but not kept in sync.
7. A TodoForge priority (`!high`) goes into the project's **Priority** field when there is one, otherwise it becomes a `priority: high` label.
8. Several TODOs become a real GitHub parent issue with sub-issues and, in the draft, a checklist of them.
9. The parent issue gets the labels the TODOs share, a short body listing the files, the latest due date, and no assignee.
10. **Create Issue** sits in the draft's title bar, in a CodeLens at the top of the draft and on `Ctrl+Enter` (`Cmd+Enter`).
11. Completion on each field line and the `/` picker both exist.
12. In `tag` mode a reopened issue turns its TODO back to `reopenIssue` (default `TODO`).
13. A TODO is never deleted by sync. **Remove TODOs Whose Issues Are Closed…** lists them and removes them only after you confirm.
14. A status from GitHub is written with a workspace edit. A file that was saved before is saved again; a file with unsaved changes is left unsaved.
15. Project views are read-only in this version; clicking an issue opens it in the issue view, a pull request on GitHub. Moving cards may come later.
16. Requests go out only on an action, a save, window focus (at most once a minute) or a refresh, with conditional requests. When the rate limit is hit, sync waits quietly and the status bar says so.
17. The issue view edits one thing per request and then shows the issue as GitHub returned it, so what you see is never a guess. Closing or reopening there runs sync for that issue's TODOs at once.
18. The board, table and timeline share one filter and one grouping, and filtering never calls GitHub: the project is read on open and on Refresh only.

## Sign-in and permissions

- TodoForge asks VS Code for a GitHub session (`vscode.authentication.getSession("github", ["repo"])`) the first time it needs one. VS Code shows its own consent prompt. TodoForge never sees a password and keeps no token: VS Code owns the session and you can sign out from the Accounts menu.
- `repo` is the scope GitHub needs to create and read issues in private repositories (the same scope the GitHub Pull Requests extension asks for).
- `project` is asked for **only** when a GitHub project is involved (a project setting or a `Projects:` line, or the project board), because GitHub Projects are reached through GraphQL with that scope.
- Automatic sync (save, focus) and draft suggestions never open a sign-in prompt: they use a session only if you already signed in. **Sync GitHub Issue Status** and **Sign In to GitHub for Suggestions** ask when needed.
- GitHub Enterprise Server uses VS Code's `github-enterprise` sign-in. Set `github-enterprise.uri` to your server (TodoForge says so when it is missing).

## Creating issues

**Create GitHub Issue…** opens one input box:

- One TODO: the title is the TODO text. Several TODOs: the title is empty for you to type the parent issue's title.
- **Enter** creates the issue right away and writes `#number` into the TODO.
- The pencil button opens `NewIssue.md` to edit every field first.
- The globe button opens the browser form instead (the 1.6 behavior).

Quick create sends the title, the body the browser form already had (TODO text, permalink to the line when the commit is on a remote branch, owner, due date, priority, labels), the labels and the owner as assignee when it looks like a GitHub login. **Quick create sends no code.**

### `NewIssue.md`

```markdown
Cache the lookup

Repository: octo-org/octo-repo
Assignees: onur
Labels: todo, tech debt
Milestone:
Projects: octo-org/1
Status: Backlog
Due: 2026-12-20

TODO in [`src/cache.ts:12`](https://github.com/octo-org/octo-repo/blob/abc1234/src/cache.ts#L12)
…

<!-- TodoForge: edit the title (first line), the fields and the description. … -->
```

- The first line is the title, then the field lines, then the description. Each empty field shows a faint hint. HTML comments are dropped.
- The description shows the file, line, commit and up to 7 lines of code around the TODO; you see it before anything is sent and can remove it.
- Values complete as you type: labels (with their colors), assignees, milestones, projects and the project's statuses. Typing `/` on a field, or at the start of an empty line, opens a picker with the same lists.
- **Create Issue** checks the fields, creates the issue(s), writes the numbers into the TODOs, closes and deletes the draft. Closing the tab cancels.
- `Status:` and `Due:` are project fields: they are set when the issue goes into a project with a single-select **Status** field and a date field whose name contains *due*, *deadline* or *target*. Without a project, the due date stays in the body.

### Labels

- `todoforge.github.labels` and the TODO's own `#labels` are always added.
- Quick create adds the tag (`TODO`, `FIXME`, …) only when the repository already has a label with that name, so TodoForge never creates a `TODO` label behind your back. In the draft the tag is on the `Labels:` line; keep it or delete it.
- GitHub silently drops labels, milestones and assignees when you have no push access.

### Several TODOs

- The draft lists the TODOs under `## Sub-issues` as a checklist. Untick one to leave it out; edit its text to change its title.
- Each sub-issue takes the parent's project and milestone and keeps its own labels, status, due date and permalink (no code).
- Issues are created one after another (GitHub asks for that to avoid secondary rate limits) and linked as sub-issues; each also says `Part of #parent`, so the link survives on GitHub Enterprise versions without sub-issues. Up to 50 TODOs at once.
- When something fails half way, the issues already made keep their numbers in the TODOs and the message says which TODOs were left out.

## Status and sync

- `TODO(~doing): …` sets a status; **Set Status…** in the tree and editor menus writes it. The tree shows it, `~done` / `status:doing,backlog` / `status:none` filter by it, and the editor styles it (`statusStyles`). This part works offline too.
- In `api` mode, for TODOs that carry `#number`:
  - marking a TODO with the closing status closes its issue; moving it away from that status reopens the issue;
  - a closed issue turns its TODO to the closing status, a reopened one to `reopenIssue`;
  - the first assignee follows the TODO's owner, and the project's due date follows the TODO's due date.
- Sync runs after a save of a file with linked TODOs, when the window gets focus (at most once a minute), and on **Sync GitHub Issue Status**. It asks GitHub only for issues changed since the last check, with an ETag, so an unchanged repository answers `304` and costs no rate limit.

## Issue view

**View GitHub Issue** (tree and editor right-click menus, the Command Palette, or *View issue in VS Code* on the hover card of a TODO with a number) opens the issue in an editor tab:

- the title, state (open, closed, not planned), author and date, **Copy link**, **Open on GitHub** and **Refresh**;
- the description and the timeline: comments, label, assignee and milestone changes, title changes, closing and reopening, commits and issues or pull requests that mention it;
- on the side: assignees, labels in their colors, projects with their Status, milestone, sub-issue progress, the parent issue, and the TODOs in the workspace that carry the number (click one to jump to it).

You can change the issue there:

- **Edit title** (an input box) and **Edit** on the description (a text box with the Markdown as written; Save or `Ctrl+Enter`).
- The ✎ next to Assignees, Labels and Milestone opens a picker with the repository's lists.
- A comment box (`Ctrl+Enter` / `Cmd+Enter` sends it), **Close issue**, **Close as not planned** and **Reopen issue**.

Each change is one request. While it is on its way every button is off, so nothing is sent twice. If GitHub refuses, its reason shows in a banner above the issue. Pull requests open read-only.

Projects need the `project` scope; without it the side says so and the rest loads.

### Safety of the page

- The page has a Content Security Policy of `default-src 'none'`, its own one script and its styles by a per-load nonce, images from `https:` only, `form-action 'none'` and `base-uri 'none'`. No remote script or style loads.
- Every text from GitHub is escaped. Descriptions and comments are the HTML GitHub already rendered and sanitized (`application/vnd.github.full+json`); TodoForge cleans it a second time: no `script`, `style`, `iframe`, `object`, `embed`, `form`, `meta`, `link` or `base`, no `on…` handlers, inline styles, `data-*` attributes or ids other than GitHub's `user-content-…`, and links only to `https:`, `http:`, `mailto:` or `#`.
- The extension handles only the page's own messages (refresh, copy, open, edit actions), and checks each value.
- `localResourceRoots` is empty: the page can read no file.

## Project board

**Open GitHub Project Board** (tree's `…` menu or the Command Palette) shows `todoforge.github.project`, or asks which of the owner's open projects to show:

- **Board**: a column for each value of the grouping field in the project's order (Status by default), with counts, and the items without a value last.
- **Table**: every item with its state, assignees, labels and the project's own fields as columns.
- **Timeline**: a bar from each item's start to its end date, with month headings and a Today line. The dates come from date fields named like *Start date* and *Target date* (or *due*, *end*, *deadline*, *finish*), else from an iteration, else from the one date field. An item with one date is a dot; items with no date are counted under the chart.
- **Group by**: Status, any other single-select or iteration field, milestone, or none. It applies to all three views.
- **Filter**: words, and `field:value` terms; `-` turns a term around. `status:Done`, `label:bug`, `assignee:octocat`, `milestone:v1.7`, `repo:octo/app`, `is:open|closed|draft|merged|issue|pr`, any project field (`priority:High`, `start-date:2026-12-01`), and an empty value for "no value" (`status:`).

An issue opens in the issue view, a pull request on GitHub (only links on the same GitHub host open). The board reads up to 500 items, once on open and again on **Refresh**; switching views, grouping and filtering cost no request.

## Requests

| Request | When |
| --- | --- |
| `GET /repos/{o}/{r}/labels`, `/milestones`, `/assignees` | quick create (labels, once per repository per window), draft suggestions and the issue view's pickers (kept five minutes) |
| `POST /repos/{o}/{r}/issues` | create |
| `POST /repos/{o}/{r}/issues/{n}/sub_issues` | several TODOs |
| `GET /repos/{o}/{r}/issues?since=…` with `If-None-Match` | sync: what changed since the last check |
| GraphQL `issueOrPullRequest(number:)` for up to 50 issues a request, with project items and due dates when a project is set | sync: state, assignees and due dates of linked issues |
| `PATCH /repos/{o}/{r}/issues/{n}` | sync (close, reopen, assignees), issue view edits |
| `GET /repos/{o}/{r}/issues/{n}`, `…/timeline` | issue view |
| `POST /repos/{o}/{r}/issues/{n}/comments` | issue view comment |
| GraphQL `node(id:)` projects, sub-issues, parent | issue view side bar |
| GraphQL `projectV2` fields and items (100 per page, up to 5 pages) | project board |
| GraphQL `addProjectV2ItemById`, `updateProjectV2ItemFieldValue`, `clearProjectV2ItemFieldValue` | a project is set: placing new issues, due date sync |
| GraphQL `projectsV2` of the owner | picking a project in the draft or for the board |

HTTP goes through Node's `https` module, so VS Code's proxy settings apply. Each request times out after 15 seconds.

## Errors

Every error names the repository and what to do: sign in again (401), ask for access or authorize SSO (403/404), wait for the rate limit (shows until when), issues turned off (410), field problems (422, with GitHub's text). A **Use Browser Form** button opens the 1.6 form with the same TODOs whenever creating through the API fails. In the issue view a refused change shows the reason above the issue; on the board, above the items.

## Not in this version

- Changing a project's Status by dragging cards on the board, or editing project fields from the table.
- Syncing labels, milestone or the project Status back into the comment (kept out on purpose, see decision 5).
