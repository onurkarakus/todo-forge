<p align="center">
  <img src="https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/icon.png" width="96" alt="TodoForge icon">
</p>

<h1 align="center">TodoForge</h1>

<p align="center">
  <b>Every TODO and FIXME in your code, in one tree, with owners, due dates and a Changes view for your branch.</b><br>
  Overdue hints and highlights in the editor. Fast on big .NET and web repos. Offline by default. No account needed. No telemetry.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=onurkarakus.todoforge"><img src="https://vsmarketplacebadges.dev/version-short/onurkarakus.todoforge.svg?label=Marketplace&color=007ACC" alt="Marketplace version"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=onurkarakus.todoforge"><img src="https://vsmarketplacebadges.dev/installs-short/onurkarakus.todoforge.svg?label=Installs" alt="Marketplace installs"></a>
  <a href="https://open-vsx.org/extension/onurkarakus/todoforge"><img src="https://img.shields.io/open-vsx/v/onurkarakus/todoforge?label=Open%20VSX" alt="Open VSX version"></a>
  <a href="https://open-vsx.org/extension/onurkarakus/todoforge"><img src="https://img.shields.io/open-vsx/dt/onurkarakus/todoforge?label=Open%20VSX%20downloads" alt="Open VSX downloads"></a>
  <a href="https://github.com/onurkarakus/todo-forge/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/demo.gif" alt="TodoForge: type a TODO with an owner, a date and a priority, see it in the tree, snooze it with a quick fix" width="1100">
</p>

## Why TodoForge

- **Works on install.** Open a folder and the TODO tree fills in. `bin/`, `obj/`, `node_modules/`, generated C# and minified files are skipped out of the box, and `.gitignore` is honored.
- **TODOs that carry meaning.** Write `TODO(onur, 2026-12-01, !high, #perf): …` and get an owner, a due date that turns red when overdue, a priority and labels. Every part is optional.
- **See what you are adding.** The **Changes** view lists TODOs you have not committed and TODOs added on your branch, from local git. Check it before you open a pull request.
- **Act from the line.** Hover a TODO for who wrote it and when, then Snooze, set a date, set a priority, pin or remove it with one click or **Ctrl+.**
- **Private by design.** Nothing leaves your machine. No sign-in, no telemetry, no network calls. AI help and the Copilot chat tools are off unless you turn them on.

## Install

- **VS Code:** get it from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=onurkarakus.todoforge), or press `Ctrl+P` and run `ext install onurkarakus.todoforge`.
- **Cursor, VSCodium and other editors that use Open VSX:** get it from [Open VSX](https://open-vsx.org/extension/onurkarakus/todoforge), or search for **TodoForge** in the Extensions view.

Open a folder and the TODO tree fills in. Coming from another TODO or comment-highlighting extension? **TodoForge: Import Settings** brings your tags, excludes and colors over. See the [migration guide](https://github.com/onurkarakus/todo-forge/blob/main/docs/migration-from-todo-tree.md).

## What's new

**1.6** turns a TODO into a GitHub issue and fixes five bugs. Every release is in the [changelog](https://github.com/onurkarakus/todo-forge/blob/main/CHANGELOG.md).

## Features

### A tree of every TODO

![The TODO tree grouped by tag next to a C# file with highlighted TODOs, an inline due-date hint and the status bar counter](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/01-overview-dark.png)

- Group by **tag**, **file**, **owner**, **label** or a flat list. Sort by location, priority, due date or age. Expand or collapse the whole tree, or toggle **Current file** to focus the active editor without changing the scan mode. The tree can follow the file you are in (`todoforge.tree.autoReveal`).
- Finds `TODO FIXME HACK BUG XXX UNDONE NOTE REVIEW OPTIMIZE` and your own tags. `NOTE`, `BUG`, `REVIEW` and `OPTIMIZE` only count with a `:` or `(`, so “// Note that…” is not a TODO.
- Reads real comments in 70+ file types, including Vue, Svelte, JSX/TSX, Astro, Razor, LaTeX and INI files. A `todoList` variable or a `"TODO"` string is not a TODO.
- In C#, also lists `throw new NotImplementedException()`, `[Obsolete]` and `#warning`.
- Markdown checklists (`- [ ]`) get their own group; tick them from the tree.
- **Jupyter notebooks** (`.ipynb`): TODOs in code and markdown cells, with the cell's own comment syntax. Outputs and raw cells are skipped. The tree shows `analysis.ipynb · cell 3:2` and opens the notebook at that cell. Notebooks are not part of the Changes view yet.
- **Pins** keep the TODOs you care about at the top, and follow the line when the file changes. Drag to reorder.
- **Mute** a TODO you never want to see again in this workspace.
- **Select many** with `Ctrl`/`Shift`-click and snooze, set a date or priority, assign, pin, unpin or mute them in one go.
- Opens instantly after a reload with the last scan, then refreshes in the background. Only changed rows are redrawn, so your selection and scroll position stay where they were.

![A Jupyter notebook with highlighted TODO, FIXME and HACK comments in its cells, listed in the TODO tree by cell](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/12-notebook-dark.png)

### Highlights that follow your theme

Tags are colored in the editor, the gutter and the overview ruler, with separate light and dark colors that pass WCAG AA contrast on the light theme. Recolor built-in tags from your theme with `workbench.colorCustomizations` (`todoforge.todoForeground`, `todoforge.fixmeForeground`, …). You can highlight only the tag, the tag and the text after it, the whole comment or the line; turn the gutter icon off, lower the opacity or add a border. Set `hideFromTree` on a tag (for example `NOTE`) to keep the color in the editor but leave it out of the tree.

TodoForge can also color `// !` (alert), `// ?` (question), `// *` (highlight) and `////` (strikethrough) markers. Those stay in the editor and do not appear in the TODO tree unless the comment also has a real TODO or FIXME tag. If those markers are already being colored in the editor, TodoForge leaves them alone until you set `todoforge.commentMarkers.enabled` yourself, so the colors do not stack.

![The light theme: a HACK comment with an "overdue 6d" hint, a BUG and a NotImplementedException](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/07-overview-light.png)

### Owners, due dates and priorities

```csharp
// TODO(onur, 2026-12-01, !high, #perf): cache the price lookup
// FIXME(@ayse): null check before Save()
// HACK(2026-11-15): remove after the API fix ships
```

- Overdue and due-soon TODOs show a hint at the end of the line (`overdue 6d`, `due in 3d · !high`).
- **Relative dates.** Inside `TODO(…)`, type `+7d`, `+2w`, `+1m`, `today`, `tomorrow` or a weekday name (`monday` … `sunday`, English) and accept the completion to insert the real date. Already wrote `TODO(me, +7d)`? The **Convert +7d to 2026-11-28** quick fix (`Ctrl+.`) or **TodoForge: Convert Relative Due Dates in This File** writes the ISO date into the comment. A weekday means the next one, never today; `+1m` keeps the day of the month (Jan 31 + 1m is the last day of February).

```csharp
// TODO(onur, +7d): …        →  TODO(onur, 2026-11-28): …
// FIXME(friday, !high): …   →  FIXME(2026-11-27, !high): …
```

- Type `todo` in a comment and pick **TODO(owner, date)** to get the snippet.
- Your name comes from `todoforge.syntax.owner` or your local `git config user.name`.
- Ticket tokens such as `#123` or `FIXME[JIRA-123]` become links in the hover card when you set `todoforge.general.ticketUrl` (for example `https://github.com/org/repo/issues/${token}` or `https://jira.example.com/browse/${token}`). Clicking them opens your browser. TodoForge itself makes no request.

| Hover card | Quick fixes |
| --- | --- |
| ![Hover card with owner, due date, priority, label, git blame and action links](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/02-hover-dark.png) | ![Quick fix menu: Snooze 1 day, 1 week, 1 month, set due date, set priority, remove, pin, mute](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/03-quick-fix-dark.png) |

### Changes: TODOs on your branch

![The Changes view: one uncommitted FIXME and two TODOs added on feature/checkout since main](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/04-changes-dark.png)

TodoForge runs read-only local git commands (`git diff`, `git ls-files`, `git merge-base`, `git blame`) to split TODOs into **Uncommitted** and **This branch**. Renamed or moved files do not list TODOs that only changed path; only newly added lines appear. The base branch is detected (`origin/HEAD`, `main`, `master`, `develop`) or set with `todoforge.git.baseBranch`. Nothing is fetched.

### Filter as you type

![Live filter with is:mine applied: 5 of 18 TODOs](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/05-live-filter-dark.png)

| Query | Shows |
| --- | --- |
| `is:mine` | yours, by inline owner or git blame |
| `is:overdue`, `is:due` | past due, has a due date |
| `is:new` | uncommitted or added on this branch |
| `is:stale` | older than `todoforge.stale.afterDays` (git blame) |
| `tag:FIXME,BUG` | these tags |
| `@ayse`, `#perf`, `path:src/api` | owner, label, path |
| `-word`, `-tag:NOTE` | exclude |
| `~done`, `status:doing,backlog`, `status:none` | status marker |

Save any filter as a **view**. Built-in views: My TODOs, Overdue, Due dates, New on this branch, Stale, FIXME and BUG, .NET code markers.

### Insights

![Insights: totals, overdue, stale, new on this branch, counts by tag, folder and owner, age from git blame, overdue and oldest lists](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/06-insights-dark.png)

Counts by tag, folder and owner, age from git blame, and the overdue and oldest TODOs. It is a local webview with a strict content security policy: no scripts or styles from the network.

### Ask Copilot about your TODOs

TodoForge adds three read-only tools for Copilot Chat and agent mode (VS Code 1.95 or later). They are **off by default**: set `todoforge.ai.chatTools` to `true` (or use the **Ask Copilot about your TODOs** step in Get Started) to turn them on.

| Tool | Reference | What it returns |
| --- | --- | --- |
| List TODOs | `#todos` | TODOs filtered by file, tag, owner, label, priority, overdue, due soon, stale, mine, new, uncommitted or this branch |
| TODO Changes | `#todoChanges` | TODOs you have not committed and TODOs added on this branch |
| TODO Details | `#todo` | One TODO with its metadata and git blame |

| | |
| --- | --- |
| ![Copilot Chat in agent mode calls the TodoForge todos tool for "which overdue TODOs are mine?" and answers from the local index](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/10-chat-tools-overdue-dark.png) | ![Copilot Chat builds a table of every TODO with file, line, tag, text, author and age from the TodoForge tools, plus a summary by tag](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/11-chat-tools-report-dark.png) |

Ask “which overdue TODOs are mine?”, “what TODOs did I add on this branch?” or “plan the FIXMEs in `src/api`”. Results are capped (50 by default, 200 at most) so a large repo does not flood the chat.

The tools read the index TodoForge already has. They never read surrounding code and make no network request. They run only when you chat and the model calls them, and VS Code shows each call. They are off in untrusted workspaces. Without Copilot or another chat extension, or on VS Code older than 1.95, nothing changes.

### Turn a TODO into a GitHub issue

Right-click a TODO in the tree, or put the cursor on one and press `Ctrl+.`, and pick **Create GitHub Issue…**. Your browser opens GitHub's "New issue" form for the folder's GitHub remote, already filled in: the TODO as the title, and a permalink to the line plus its owner, due date, priority and labels in the body. Select several TODOs in the tree to get one issue with a task list.

Review the form and submit it on GitHub. Back in VS Code, paste the new issue number and TodoForge writes it into the comment (`// TODO: #42 cache the lookup`), so the TODO links to its issue from then on.

That is the default, `browser` mode: TodoForge sends nothing itself and needs no sign-in or token; GitHub fills the form from the link. Set `todoforge.github.repository` for another repository or GitHub Enterprise, `todoforge.github.labels` for labels, and `todoforge.github.project` (such as `octo-org/1`) to add each issue to a GitHub project.

### Work with GitHub issues inside VS Code (opt-in)

**Offline by default. No account needed. No telemetry.** Everything in this section is off until you set `todoforge.github.mode` to `api`. Then TodoForge uses the GitHub sign-in VS Code already has (the same one as Settings Sync or the GitHub Pull Requests extension); it never asks for or stores a token.

<!-- Screenshot: the Create Issue box with the pencil button (dark theme). -->

- **Create an issue without leaving the editor.** **Create GitHub Issue…** shows one box with the TODO as the title. Press `Enter` to create the issue right away, or the pencil button to edit everything first. The new number is written into the TODO.
- **Edit the issue in a `NewIssue.md` draft.** The draft has the title on the first line, then Repository, Assignees, Labels (the TODO's tag and labels), Milestone, Projects, Status and Due, then the description with the file, line, commit and the code around the TODO. Labels, assignees, milestones, projects and statuses complete as you type (labels with their colors), and `/` opens a picker. Press **Create Issue** in the editor title bar or `Ctrl+Enter` (`Cmd+Enter`). The draft is deleted afterwards.
- **Several TODOs become a parent issue with sub-issues.** Select them in the tree. The draft lists one sub-issue per TODO; untick any to leave it out. Each sub-issue takes the project and milestone of the parent and keeps its own labels, status and due date, and each TODO gets its own number.
- **Status in the comment.** Write `TODO(~doing): …`, or use **Set Status…** in the tree or editor menu: `~todo`, `~backlog`, `~doing`, `~done`. Done TODOs are struck through (change the look with `todoforge.highlighting.statusStyles`), and you can filter with `~done` or `status:doing`. This works offline too. With `todoforge.github.statusMode` set to `tag`, the tag itself changes instead (`TODO` → `DONE`).
- **Open and closed stay in sync.** Mark a TODO `~done` and its issue closes; close the issue on GitHub and the TODO becomes `~done`; reopen it and the TODO goes back to `~todo`. The first assignee and the project's due date follow the TODO's owner and due date. TodoForge checks when you save a file with linked TODOs, when the window gets focus (at most once a minute) and on **Sync GitHub Issue Status**, and uses conditional requests so an unchanged repository costs almost nothing. A TODO is never deleted by sync; **Remove TODOs Whose Issues Are Closed…** does that only after you confirm.
- **Read and answer the issue in VS Code.** Click `#42` in the hover card, or right-click the TODO and pick **View GitHub Issue**. You see the description, comments, label and assignee changes and linked pull requests, and you can edit the title and description, change labels, assignees and milestone, comment, and close or reopen the issue.
- **See the project board.** **Open GitHub Project Board** (tree toolbar) shows the project as a board, a table or a timeline with a Today line, with a filter (`status:Done label:bug -is:closed`) and grouping by status, iteration or milestone. It is read-only; click an issue to open it.

<!-- Screenshot: the NewIssue.md draft with label suggestions. -->
<!-- Screenshot: the issue view next to the code. -->
<!-- Screenshot: the project board, timeline tab. -->

Requests go only to GitHub (or your GitHub Enterprise server, which needs `github-enterprise.uri`), only for the repositories of your workspace, and only when you act, save, focus the window or refresh. `api` mode is off in untrusted workspaces.

### Explain a TODO with AI

Turn on `todoforge.ai.enabled`, then right-click a TODO in the tree, or put the cursor on a TODO and open **TodoForge** in the editor's right-click menu, and pick **Explain TODO with AI…** (also in the Command Palette). The first time, TodoForge asks for your consent. It then sends the TODO and up to 40 lines around it to a chat model you already have in VS Code, such as GitHub Copilot (you pick one if there are several). The answer streams into a Markdown tab beside your code: what the TODO asks for, a short plan, a code sketch and open questions. Off by default and off in untrusted workspaces.

### Get started in a minute

![The Get Started walkthrough in the light theme](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/09-walkthrough-light.png)

The walkthrough opens from **TodoForge: Get Started**. If you already have tags, excludes or comment markers set up, **TodoForge: Import Settings** can bring them over. The same command also reads Visual Studio (`.vssettings`) and Rider (`.DotSettings`) files.

![Completion inside a comment offering TODO and TODO(owner, date)](https://raw.githubusercontent.com/onurkarakus/todo-forge/main/media/screenshots/08-snippet-light.png)

## Commands and keys

| Command | Key |
| --- | --- |
| Go to Next TODO in File | `Ctrl+Alt+PageDown` (`Cmd+Alt+PageDown`) |
| Go to Previous TODO in File | `Ctrl+Alt+PageUp` (`Cmd+Alt+PageUp`) |
| Filter… (when the tree has focus) | `Ctrl+Alt+F` (`Cmd+Alt+F`) |
| Quick fixes on a TODO | `Ctrl+.` (`Cmd+.`) |
| Snooze / Set Due Date / Set Priority / Assign to Me / Assign Owner… / Pin / Mute on many TODOs | select them in the tree, right-click |
| Convert Relative Due Dates in This File | Command Palette, editor right-click menu |
| Go to TODO… | Command Palette |
| Show My TODOs / Show All TODOs | Command Palette, tree toolbar |
| Show Current File Only / Show All Files | Command Palette, tree toolbar |
| Expand All / Collapse All | Command Palette, tree toolbar |
| Open Saved View… / Save Current View… | Command Palette, tree menu |
| Show Insights | Command Palette, tree toolbar |
| Import Settings… | Command Palette, tree menu |
| Copy View as Markdown Checklist / Export View as Markdown… or JSON… | Command Palette, tree menu |
| Open Ticket | hover, tree menu |
| Create GitHub Issue… | tree and editor right-click menu, quick fixes, Command Palette |
| Set Status… | tree and editor right-click menu, Command Palette |
| Create Issue (in a `NewIssue.md` draft) | `Ctrl+Enter` (`Cmd+Enter`), editor title bar |
| View GitHub Issue / Sync GitHub Issue Status / Open GitHub Project Board / Remove TODOs Whose Issues Are Closed… | tree menus and Command Palette, in `api` mode |
| Explain TODO with AI… | tree and editor right-click menu, Command Palette, after you opt in |

## Settings

The defaults are meant to be left alone. The ones people change most:

| Setting | Default | What it does |
| --- | --- | --- |
| `todoforge.general.tags` | `TODO FIXME HACK BUG XXX UNDONE NOTE REVIEW OPTIMIZE` | Tags to find. |
| `todoforge.general.strictTags` | `NOTE BUG REVIEW OPTIMIZE` | Tags that need `:` or `(` after them. |
| `todoforge.general.caseSensitive` | `true` | `todo` in prose is not a TODO. |
| `todoforge.scanning.excludeGlobs` | .NET, node and generated files | Paths to skip. |
| `todoforge.scanning.mode` | `workspace` | Or only open files / the current file. |
| `todoforge.tree.groupBy` | `tag` | `tag`, `file`, `owner`, `subtag`, `flat`. |
| `todoforge.tree.sortBy` | `location` | `location`, `priority`, `due`, `age`. |
| `todoforge.highlighting.style` | `tag` | `tag`, `text` (tag and the text after it), `comment` or `line`. |
| `todoforge.highlighting.inlineHints` | `true` | `overdue 3d` after the line. |
| `todoforge.highlighting.tags` | `{}` | Per-tag colors, icons, ruler, `hideFromTree`, opacity, border. |
| `todoforge.highlighting.gutterIcons` | `true` | Gutter icon next to each TODO. |
| `todoforge.commentMarkers.enabled` | `true` | Color `// !`, `// ?`, `// *` and `////` markers in the editor. |
| `todoforge.general.ticketUrl` | `""` | URL template for `#123` / `JIRA-123`. Opens in the browser on click. |
| `todoforge.tree.autoReveal` | `true` | Reveal the active file in the tree without taking focus. |
| `todoforge.dotnet.codePatterns` | `true` | `NotImplementedException`, `[Obsolete]`, `#warning`. |
| `todoforge.markdown.enabled` | `true` | Find `- [ ]` checklist items. |
| `todoforge.statusbar.format` | `compact` | `2/18 ⚠1`, or per-tag counts. |
| `todoforge.problems.enabled` | `false` | Also list TODOs in Problems. |
| `todoforge.codelens.enabled` | `false` | Pin / Snooze above each TODO. |
| `todoforge.syntax.owner` | `""` | Your name for `is:mine`; empty uses git. |
| `todoforge.stale.afterDays` | `180` | When a TODO counts as stale. |
| `todoforge.git.enabled` | `true` | Changes view, blame, `is:mine`. |
| `todoforge.git.baseBranch` | `""` | Branch for “This branch”; empty detects it. |
| `todoforge.ai.enabled` | `false` | Opt in to Explain TODO with AI. |
| `todoforge.ai.chatTools` | `false` | Opt in to the Copilot Chat tools (`#todos`, `#todoChanges`, `#todo`). |
| `todoforge.github.repository` | `""` | Repository for **Create GitHub Issue…**; empty uses the folder's GitHub remote. |
| `todoforge.github.labels` | `[]` | Labels for new issues. |
| `todoforge.github.project` | `""` | Add new issues to this GitHub project, such as `octo-org/1`. |
| `todoforge.github.mode` | `browser` | `browser` opens GitHub's form, no network. `api` creates and syncs issues with your VS Code GitHub sign-in. |
| `todoforge.github.statusMode` | `marker` | `marker` writes `~done`; `tag` changes the tag (`TODO` → `DONE`). |
| `todoforge.github.statusTag` | `{"closeIssue": "done", "reopenIssue": "todo"}` | Which status closes an issue and which one a reopened issue gets. |
| `todoforge.github.writeStatusToComment` | `true` | Write a status that comes from GitHub into the comment; `false` only shows it in the tree and hover. |
| `todoforge.github.autoSync` | `true` | Sync on save and window focus in `api` mode; `false` syncs only on the command. |
| `todoforge.highlighting.statusStyles` | done struck through | Look of each `~status` in the editor: strikethrough, opacity, color, italic. |

All 59 settings are listed in the Settings editor under **TodoForge** (**TodoForge: Open Settings**).

## Privacy

- **No network by default.** TodoForge makes no HTTP requests. Scanning uses the bundled ripgrep; git features run local, read-only git commands. Ticket links, raw URLs and the GitHub issue form open in your browser only when you click them; nothing is sent until you submit the form on GitHub yourself.
- **GitHub `api` mode is opt-in.** Only with `todoforge.github.mode` set to `api` does TodoForge call the GitHub API, with the GitHub sign-in VS Code already has (scope `repo`, plus `project` when you set a project). It sends what you put in an issue, and reads the issues your TODOs link to, their comments and your project. It never stores a token, never polls in the background, and is off in untrusted workspaces.
- **No telemetry, no account needed.**
- **Your data stays in VS Code.** Pins, muted TODOs and saved views live in VS Code's workspace and global state. The last scan result (TODO lines and their metadata, at most 20,000 TODOs) is kept in VS Code's storage for this workspace so the tree opens instantly; it is never written to your repo. Nothing is written to your repo unless you edit a TODO (snooze, set a date, remove) or export a view.
- **AI is opt-in.** With `todoforge.ai.enabled` on, **Explain TODO with AI** asks for consent once, then sends only the TODO and nearby lines to a chat model you already have in VS Code (for example GitHub Copilot). Off by default, and off in untrusted workspaces.
- **Chat tools are opt-in.** Off by default; turn on `todoforge.ai.chatTools`. When they are on and you chat with Copilot (or another chat model in VS Code) and the model calls a TodoForge tool, the tool returns TODO lines and their metadata (path, line, tag, text, owner, dates, labels, blame author) from TodoForge's local index to that chat. That chat model, and its provider's terms, then see that data, as with any file you attach. TodoForge makes no request itself, never sends surrounding code, and does nothing when you do not chat.
- **Untrusted workspaces.** Scanning and highlights work; git, the workspace's custom regex, AI, the chat tools and GitHub `api` mode stay off.

See [SECURITY.md](https://github.com/onurkarakus/todo-forge/blob/main/SECURITY.md) for how to report a problem.

## FAQ

**Does it work alongside other TODO or comment-highlighting extensions?** Yes. They can run together; turn one off if highlights stack. If another extension is already coloring `// !`, `// ?`, `// *` or `////` markers, TodoForge leaves those markers to it until you set `todoforge.commentMarkers.enabled` yourself. **Import Settings** can copy tags, excludes and markers from other TODO and comment-highlighting extensions, and from Rider and Visual Studio.

**Are Jupyter notebooks scanned?** Yes, `.ipynb` code and markdown cells (not outputs or raw cells). A notebook larger than `todoforge.scanning.maxFileSizeKb` (1 MB, outputs included) is skipped; raise the limit or clear large outputs. Add `**/*.ipynb` to `todoforge.scanning.excludeGlobs` to turn notebooks off.

**My TODO is not found.** Check that it is in a comment, that the tag is in `todoforge.general.tags`, and that the file is not excluded (`.gitignore`, `files.exclude`, `todoforge.scanning.excludeGlobs`). Strict tags (`NOTE`, `BUG`, …) need a `:` or `(`. The **TodoForge** channel in the Output panel has the details.

**How fast is it?** Activation does not wait for the scan, and after a reload the tree shows the saved index within a few dozen milliseconds. On a 20,000-file test repo a full scan takes about 55–80 ms and one changed file about 7–10 ms. Four workspace folders of 5,000 files each scan in about 50 ms instead of about 77 ms one by one. The Marketplace and Open VSX serve a package built for your platform, about 2–3 MB. Details in [docs/perf-notes.md](https://github.com/onurkarakus/todo-forge/blob/main/docs/perf-notes.md).

**Does it support Remote SSH, WSL, Dev Containers and Codespaces?** Yes, it runs where your files are. It does not support virtual workspaces (such as vscode.dev with a GitHub repo) because it needs ripgrep and git.

**Where do pins and saved views go?** VS Code's storage for this workspace (pins, mute) and for you (saved views). Not in your repo.

More answers in [docs/faq.md](https://github.com/onurkarakus/todo-forge/blob/main/docs/faq.md).

## Feedback

Found a bug or missing something? [Open an issue](https://github.com/onurkarakus/todo-forge/issues). Release notes are in [CHANGELOG.md](https://github.com/onurkarakus/todo-forge/blob/main/CHANGELOG.md).

TodoForge is MIT licensed.
