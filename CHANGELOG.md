# Changelog

All notable changes to TodoForge. Dates are in the Europe/Istanbul time zone.

## [Unreleased]

### Added

- Work status in the metadata: `TODO(~doing): …` with `~todo`, `~backlog`, `~doing` or `~done`. The tree shows it after the TODO, the hover card has a Status row, and the filter takes `~done`, `-~done`, `status:doing,backlog` and `status:none` (#2).
- **Set Status…** in the tree and editor right-click menus and on the hover card. It works on several selected TODOs at once and can clear the status.
- Done TODOs are struck through and dimmed in the editor. `todoforge.highlighting.statusStyles` sets the look per status (`strikethrough`, `opacity`, `color`, `italic`); `"done": { "strikethrough": false, "opacity": 1 }` turns it off.
- `todoforge.github.mode`. The default `browser` works as before: the filled form opens in your browser, with no request and no sign-in. With `api`, **Create GitHub Issue…** opens a title box; Enter creates the issue with VS Code's GitHub sign-in and writes `#number` into the TODO, and the globe button opens the browser form instead. Clear messages for a refused sign-in, a missing repository, turned-off issues, rate limits and single sign-on. Off in untrusted workspaces (#2).
- The pencil button in that title box opens a `NewIssue.md` draft to edit the title, repository, assignees, labels, milestone and description before creating the issue. **Create Issue** is in the editor title bar, on a CodeLens and on Ctrl/Cmd+Enter; closing the tab cancels (#2).
- Suggestions in the draft: labels with their colors, assignees and open milestones from the repository, and `/` to pick from a list (`/Labels`, `/Assignees`, `/Milestone` at the start of an empty line). They use an existing GitHub sign-in and stay quiet without one, offering **Sign In to GitHub for Suggestions** instead (#2).
- Several TODOs in `api` mode become a parent issue with one GitHub sub-issue each (up to 50), and each TODO gets its own number. Sub-issues keep their TODO's labels and owner and take the parent's milestone. The draft lists them as a checklist to untick or rename. If GitHub stops halfway, the issues already made stay, and sending the draft again makes only the rest; where GitHub refuses sub-issues, each one says "Part of #N" instead (#2).
- In `api` mode new issues go into `todoforge.github.project` or the draft's `Projects` line: Status from the TODO's `~status` (Backlog when there is none), Priority and the due date in the project's fields when it has them, else a `priority: …` label and a due line in the body. Sub-issues go to the same project with their own status and dates. The `project` scope is asked for only when a project is used, and the draft suggests projects and statuses (#2).
- Open/closed sync in `api` mode: `~done` closes the linked issue, leaving it reopens it, and an issue closed or reopened on GitHub sets the TODO to `~done` or `~todo`. Runs on save, on window focus (at most once a minute) and from **Sync GitHub Issue Status**, with conditional requests so an unchanged repository costs one cheap request. The first time a done TODO meets an open issue, TodoForge asks before closing it. When GitHub's rate limit is reached, a status bar item says until when sync waits. New settings `todoforge.github.statusTag`, `todoforge.github.writeStatusToComment` and `todoforge.github.autoSync` (#2).
- Sync also keeps the TODO's owner in step with the issue's first assignee, and the due date with the project's date field. `todoforge.github.statusMode: tag` changes the tag itself (`TODO` → `DONE`) instead of writing `~done`. **Remove TODOs Whose Issues Are Closed…** removes the comments of TODOs whose issues are closed, after you pick and confirm them (#2).
- **View GitHub Issue** in `api` mode opens a TODO's issue in an editor tab: description, comments, label and assignee changes, linked pull requests, and on the side assignees, labels, projects, milestone, sub-issues and the TODOs that carry the number. Loaded on open, after a change and on Refresh. Also on the hover card as *View issue in VS Code* (#2).
- In the issue view you can edit the title and description, change labels, assignees and the milestone, write a comment, and close (as completed or not planned) or reopen the issue. A refused change shows GitHub's reason above the issue; closing or reopening updates the TODOs that carry the number (#2).
- **Open GitHub Project Board** in `api` mode shows a GitHub project as a board (a column per Status, with counts) or a table (the project's fields as columns), with a filter such as `status:Done label:bug -is:closed`. Issues open in the issue view, pull requests on GitHub. Read-only; read once on open and on Refresh, up to 500 items (#2).
- The project board's **Timeline** tab draws a bar from each item's start to end date (named date fields or an iteration) with month headings and a Today line, and **Group by** groups the board, table and timeline by Status, another single-select or iteration field, or milestone (#2).

### Changed

- The saved TODO index has a new format, so the first start after updating scans the workspace once.
- The privacy notes in the README, SECURITY.md and the FAQ describe GitHub `api` mode, and `docs/github-issues.md` lists every request it makes and when (#2).

## [1.6.0] - 2026-12-12

Turn a TODO into a GitHub issue.

### Added

- **Create GitHub Issue…** in the tree and editor right-click menus, the quick fixes and the Command Palette. It opens GitHub's "New issue" form in your browser, filled from the TODO: the text as the title, and a permalink to the line, owner, due date, priority and labels in the body. Several TODOs selected in the tree become one issue with a task list. After you submit it, paste the issue number and TodoForge writes `#42` into the comment, and offers to set `todoforge.general.ticketUrl` so issue numbers become links. No sign-in or token: TodoForge only opens the link (#2).
- `todoforge.github.repository` (default: the folder's `origin` or `upstream` GitHub remote; set it for GitHub Enterprise), `todoforge.github.labels` and `todoforge.github.project` (`owner/number`, adds the issue to a GitHub project).

### Fixed

- TODOs with a ticket number or a web link lost most of their right-click actions in the tree (Snooze, Set Due Date, Set Priority, Assign, Pin, Unpin, Mute, Copy and Remove). They are back.
- With `todoforge.regex.multiline` on, a TODO on the next line was added to the text of the TODO above it in open editors. A multiline TODO now stops at the next TODO.
- Removing or ticking a Markdown checklist item from the tree after the file had changed could remove or tick a different line. TodoForge now checks that the line is still the same one first.
- An email address in a TODO was read as an `@` sub-tag: `TODO: email onur@example.com` showed as `email onur.com` with the sub-tag `@example`. An `@` inside a word is now left alone.
- Code at the start of a line, such as `todo.append(x)` or `Todo item = new Todo()`, was listed as a TODO, and **Remove TODO** could delete that line of code. A tag at the start of a line with no comment mark on it, as inside a block comment, now counts only in capitals (`TODO refactor`) or with a colon (`todo: refactor`). Lowercase `todo fix` lines without a colon inside a block comment are no longer found.

## [1.4.0] - 2026-12-07

TODOs in Jupyter notebooks.

### Added

- Jupyter notebooks (`.ipynb`). TODOs in code and markdown cells are listed in the tree as `analysis.ipynb · cell 3:2`, highlighted in the cell, and open the notebook at the right cell and line. Each cell uses its own language's comments (Python, R, Julia, SQL, C#, …), markdown cells their checklists. Outputs, raw cells and strings are skipped. Hover cards, quick fixes, completion, CodeLens, next/previous TODO and edits from the tree (snooze, set a date, priority, owner, remove, tick a checklist) work in cells too. An open notebook updates as you type.
- Chat tools and exports carry the cell (`cell` field, `path · cell n:line` references).

### Changed

- The saved index moved to `index-v2.json` because TODOs can now carry a cell; the first start after the update scans as usual.

### Notes

- Notebook TODOs are not shown in the Changes view, blame or the Problems panel yet: git sees an `.ipynb` as JSON lines, not cell lines. Notebooks above `todoforge.scanning.maxFileSizeKb` (1 MB by default, outputs included) are skipped; raise it or add `**/*.ipynb` to the excludes to opt out.

## [1.2.1] - 2026-11-22

### Fixed

- The Changes view treated a renamed or moved file as new, so TODOs that only changed path showed up as added on the branch. Rename and copy detection now keeps those off the list; only lines that were actually added are shown.

## [1.2.0] - 2026-11-21

Faster to open, quicker to triage, smaller to download.

### Added

- Relative due dates. Inside `TODO(…)`, `+7d`, `+2w`, `+1m`, `today`, `tomorrow` and English weekday names (`monday` … `sunday`) complete to the ISO date they mean today. `TODO(me, +7d)` already in a comment gets a **Convert +7d to 2026-11-28** quick fix, a **Convert all relative due dates in this file** quick fix and the **TodoForge: Convert Relative Due Dates in This File** command. The comment always ends up with a fixed date. Until converted, a relative value is neither the owner nor a due date.
- Bulk actions in the TODO tree. Select several TODOs (`Ctrl`/`Shift`-click) and Snooze, Set Due Date, Set Priority, Assign to Me, Assign Owner…, Pin, Unpin or Mute them all at once. File edits are one undo step.
- **Assign Owner…**: set any owner on one or many TODOs (tree and editor menus, Command Palette).
- Instant tree after a reload. The last scan is saved in VS Code's storage for this workspace (`index-v1.json`, versioned, at most 20,000 TODOs and 8 MB) and shown as soon as the window opens; a fresh scan then runs in the background. A change to tags, excludes, scan mode, folders, trust or the extension version starts clean.

### Changed

- The TODO tree redraws only the rows that changed instead of the whole tree, so the selection and scroll position stay put while you edit.
- Multi-root workspaces scan up to three folders in parallel (four folders of 5,000 files: about 48 ms instead of about 77 ms).
- File watching is scoped to each workspace folder and is off in the open-files and current-file scan modes. Deleting a folder updates the index without walking every TODO.
- Platform-specific packages: the Marketplace and Open VSX serve a VSIX with only your platform's ripgrep binary (about 2–3 MB instead of about 15 MB). A universal package is still built. Package files go to `vsix/<version>/`.
- README: Open VSX downloads badge and a "New in 1.2" section.

### Fixed

- An edit made just before a file was deleted or its editor closed could bring the file's TODOs back until the next full scan.

### Repository

- Issue templates for bug reports and feature requests.

## [1.1.2] - 2026-11-20

Listing fix only. Same features as 1.1.0.

### Fixed

- Marketplace version and installs badges showed "retired badge". They now come from vsmarketplacebadges.dev.

### Added

- Open VSX version badge. TodoForge is now also published on Open VSX.

## [1.1.1] - 2026-11-18

Marketplace listing and documentation. Same features as 1.1.0.

### Changed

- Sharper short description and keywords for Marketplace search.
- README: version, installs and rating badges, the demo GIF at the top, and absolute image URLs.

### Documentation

- The README now leads with what TodoForge offers. Q&A on the Marketplace page points to GitHub issues.

## [1.1.0] - 2026-11-15

Comment colors in the editor, clickable tickets, a focus mode for the current file and easier moves from other TODO extensions. Still offline, no account, no telemetry.

### Added

- **Comment markers**, Better Comments style: `// !` alert, `// ?` question, `// *` highlight and `////` strikethrough, plus your own markers (`todoforge.commentMarkers.*`). They only color the editor and stay out of the TODO tree unless the comment also has a real TODO or FIXME tag. Colors follow the theme and `workbench.colorCustomizations`. If Better Comments or Better Comments Next is installed, TodoForge leaves the markers to that extension until you set `todoforge.commentMarkers.enabled` yourself.
- **Current file** toggle in the tree toolbar. It focuses the tree on the active editor without changing `todoforge.scanning.mode`.
- **Expand All** and **Collapse All** in the tree toolbar and the Command Palette.
- The tree can follow the file you are in (`todoforge.tree.autoReveal`, on by default).
- **Clickable tickets**: `#123`, `FIXME[JIRA-123]` and `PROJ-123` open in your browser from the hover card and the tree when `todoforge.general.ticketUrl` is set (placeholders `${token}`, `${subTag}`, `${tag}`). Raw `https://` links in a comment are always clickable. No API and no issue sync.
- **Copy View as Markdown Checklist** copies the filtered tree to the clipboard.
- Highlight options:
  - per-tag `hideFromTree`: keep the color in the editor, leave the tag out of the tree
  - `todoforge.highlighting.style` value `text`: the tag plus the text after it
  - global and per-tag opacity, and an optional border
  - a gutter icon toggle (`todoforge.highlighting.gutterIcons`) and more built-in icons
- **Import Settings** also reads Better Todo Tree, Better Comments and Better Comments Next, including ticket URL templates and `hideFromTree` when they exist.

### Changed

- **Show Insights** is now in the tree toolbar instead of the `…` menu. **Refresh** moved into the `…` menu, since the tree refreshes on its own.

### Documentation

- README: a section on **Explain TODO with AI**, screenshots of the Copilot chat tools, and a demo video.
- The comparison table now covers Better Todo Tree (the maintained Todo Tree fork, GPL-3.0) and TODO Lens, where git blame, My TODOs and export are paid features. They stay free in TodoForge.
- Contributors: the Run and Debug view has configurations for unit tests, integration tests and the sample projects in `test/fixtures` (see `CONTRIBUTING.md`).

## [1.0.0] - 2026-11-04

First Marketplace release. TodoForge 1.0 is an editor-only release for individual developers: offline, no account, no telemetry, no network.

### Added

- **Inline metadata**: `TODO(owner, 2026-12-01, !high, #label): text`. Owner, due date, priority and labels are optional and can come in any order.
- **Hover card** with owner, due date, priority, labels, git blame (author, age, commit) and one-click actions.
- **Quick fixes** (`Ctrl+.`): snooze 1 day, 1 week or 1 month, set due date, set priority, assign to me, remove the TODO, pin, mute.
- **Snippet completion** inside comments: `TODO:` and `TODO(owner, date)`.
- **Inline hints** after the line: `overdue 6d`, `due in 3d · !high`.
- **Changes view**: TODOs you have not committed and TODOs added on your branch, from read-only local git.
- **Git blame** for age and author, `is:mine`, and stale TODOs (`todoforge.stale.afterDays`).
- **Live filter** with a query language: `is:mine is:overdue is:due is:new is:stale tag: @owner #label path: -word`.
- **Saved views**, plus built-in views (My TODOs, Overdue, Due dates, New on this branch, Stale, FIXME and BUG, .NET code markers).
- **Pins** at the top of the tree that follow the line as the file changes, with drag-and-drop ordering.
- **Mute** a TODO in this workspace, and **Unmute TODOs…** to bring it back.
- **Insights** panel: counts by tag, folder and owner, age from git blame, and the overdue and oldest TODOs. Local webview with a strict CSP.
- **Explain TODO with AI** (opt-in, off by default): uses a chat model you already have in VS Code through the Language Model API, after a one-time consent prompt.
- **Copilot Chat tools** (VS Code 1.95+): `#todos` lists and filters TODOs, `#todoChanges` lists uncommitted and branch TODOs, `#todo` shows one TODO with blame. Read-only, local index only, capped results. Off by default: opt in with the new setting `todoforge.ai.chatTools` or the new Get Started step. Off in untrusted workspaces. Nothing changes on older VS Code or without a chat extension.
- **Import Settings** from Todo Tree, JetBrains Rider/ReSharper (`.DotSettings`) or Visual Studio (`.vssettings`) in one command.
- **Group by owner** and **label**, and **sort by priority, due date or age**.
- **Next/previous TODO in file** keybindings: `Ctrl+Alt+PageDown` / `Ctrl+Alt+PageUp`.
- **Status bar** counter (`2/18 ⚠1`: this file, total, overdue) with a per-tag format.
- **Problems panel** integration (off by default) with per-tag severity.
- Comment syntax for Vue, Svelte, JSX/TSX, Astro, MDX, LaTeX and INI-style files.
- `UNDONE` tag (Visual Studio's default list).
- **.NET code markers** in C#: `throw new NotImplementedException()`, `[Obsolete]` and `#warning` (`todoforge.dotnet.codePatterns`).
- Theme colors (`todoforge.<tag>Foreground` / `Background`, plus overdue, due-soon, stale and hint colors) with WCAG AA contrast on light themes.
- New icon, activity bar icon and gallery banner.
- Get Started walkthrough and welcome views.
- English and Turkish localization.
- Untrusted workspaces run in limited mode: scanning and highlights work; git, the workspace custom regex and AI are off.
- Per-platform VSIX builds with only that platform's ripgrep.

### Changed

- **Quieter defaults**: tags are case-sensitive, and `NOTE`, `BUG`, `REVIEW`, `OPTIMIZE` only count when followed by `:` or `(`.
- More default excludes: `packages/*.*.*`, `*.g.cs`, `*.g.i.cs`, `*.designer.cs`, `*.min.*`.
- Scanning shows progress on the TODO view instead of a notification.
- Tag groups in the tree follow the order of `todoforge.general.tags`.
- `todoforge.general.tagGroups` is now an array of `{ name, tags }`. Old object values are converted.
- The Todo Tree prompt became the **Import Settings** command; the first-run offer is still there and can be turned off with `todoforge.migrateFromTodoTree`.

### Removed

- **My Tasks** was replaced by **Pins**. Tasks stored by 0.1 are not migrated; pin the TODOs you want to keep at the top.
- `todoforge.tasks.updateSourceOnDone` and the task storage settings.
- The "Track as Task" CodeLens. CodeLens now offers Pin and Snooze (off by default).

### Fixed

- `;` comments in INI, `.properties`, `.cfg` and `.editorconfig` files were not found.
- Changing a color or tree setting no longer rescans the whole workspace.
- The Changes view, `is:uncommitted` and `is:new` now follow unsaved edits: lines added or removed above a TODO no longer move it in or out of the view until you save. Reverting the file restores the saved state.

### Tests

- Integration run in Restricted Mode (workspace trust on): scanning works, git stays off, a workspace custom regex is ignored, chat tools refuse.
- Integration tests for the chat tools and for Changes with unsaved edits.

## [0.1.0] - 2026-10-26

Internal preview, never published to a marketplace.

### Added

- Workspace scan for TODO, FIXME, HACK, BUG, NOTE, XXX, REVIEW, and OPTIMIZE in comments.
- Tree grouped by tag, file, sub-tag, or a flat list, with filter, badge, and status bar counts.
- Editor highlights and overview ruler marks.
- My Tasks, with priority, due date, note, and subtasks. Storage stays in VS Code unless you choose a workspace file.
- Markdown checklists in their own group. Toggling a checkbox writes the file.
- Optional CodeLens actions: Track as Task and Copy.
- First-launch copy of supported Todo Tree settings.
- Default excludes for `bin/`, `obj/`, `.vs/`, `packages/`, `node_modules/`, and generated C# files.
