# Architecture

TodoForge is a single VS Code extension bundled with esbuild into `dist/extension.js`. It activates on `onStartupFinished`, registers everything, and schedules the first scan so activation stays near 50 ms.

## Principles

- **Editor-only.** No network by default, no telemetry, no account. Git is used read-only and locally. GitHub `api` mode is the one opt-in exception; see [github-issues.md](github-issues.md).
- **Pure core, thin edges.** Parsing, matching, querying, grouping, git output parsing, pins and insights are pure TypeScript and unit tested without VS Code. VS Code APIs live in `core/`, `features/`, `tree/*Provider.ts`, `highlighting/highlighter.ts` and `controller.ts`.
- **Quiet by default.** Case-sensitive tags, strict common-word tags, generous excludes, no notifications during scans, Problems and CodeLens off.

## Data flow

```
ripgrep (bundled) ──► scanning/scanner ──► parseLine (+ syntax/commentContext, syntax/metadata)
                                              │
file watcher / editor edits ──► core/engine ──┤  index of TodoMatch per file, dirty-buffer overlay
                                              │
             git/gitContext (diff, blame) ────┤
             core/state (pins, mute, query) ──┤
                                              ▼
                                       controller.publish()
              ┌──────────────┬──────────────┼───────────────┬─────────────────┐
         tree/todoTree   tree/changes   highlighting    features/*        status bar
          (grouping,      (uncommitted,  (decorations,   (hover, quick     (summary)
           query, pins)    this branch)   hints)          fixes, problems,
                                                          insights, AI)
```

## Modules

| Folder | Role | VS Code API |
| --- | --- | --- |
| `scanning/` | ripgrep runner (roots in parallel), `parseLine`, path filter (picomatch), index store, saved index (`indexCache`), line shifting on edits | no (except `rgPath` file lookup) |
| `syntax/` | comment syntax for 70+ file types, comment-context detection, inline metadata `TODO(owner, date, !prio, #label)`, relative dates (`+7d`, `friday`), TODO removal plans, `ticketLink` (writes `#42` into a TODO) | no |
| `git/` | `diffParse`, `blameParse` (pure); `gitService` runs `git` with safe flags; `gitContext` caches change sets and blame, watches `.git/HEAD` and reads remotes for issue links | `gitContext` only |
| `core/` | `engine` (scan, watch, debounce, multi-root, scan modes, progress on the view), `state` (pins, mute in workspace state; saved views in global state) | yes |
| `tree/` | `query` (filter language), `grouping`, `elements`, `treeDiff` (which rows changed), providers for the TODO tree and Changes view, export | providers only |
| `highlighting/` | `palette` (built-in tag colors per theme, contributed colors), `commentMarkers` (Better Comments-style decorations, pure), `hints`, `decorationFactory`, `highlighter` | yes (except `commentMarkers`, `rangePlan`, `palette`, `hints`) |
| `features/` | hover card, code actions, completion, diagnostics, status bar, insights panel, AI, import settings, editing helpers, checkbox toggle, `githubIssue` (opens the filled GitHub issue form with `utils/github`, links the issue number back), and for `api` mode `githubSession` (sign-in, HTTPS transport), `githubCreate` / `githubDraft` / `githubSubIssues` / `githubProject` (creating issues), `githubSync` (open/closed, owner and due date), `issueView` and `projectBoard` (webviews) | yes |
| `tools/` | `todoTools`: input → query, filters, records and size-capped rendering for the chat tools | no |
| `pins/` | fingerprints that survive line moves, resolution, ordering | no |
| `insights/` | `model` (counts, ages, lists) and `render` (CSP HTML) | no |
| `config/` | settings reader and writer, defaults, migration, importers for Todo Tree, Better Todo Tree, Better Comments, Rider and Visual Studio | `settings` only |
| `utils/` (GitHub) | `githubApi` (REST and GraphQL client over an injected transport), `issuePlan`, `issueDraft`, `issueSync` (who wins in a sync), `projectFields`, `issueHtml` and `boardHtml` (escaped page HTML, `sanitizeHtml`), `board` (filter, grouping, timeline layout) | no |

## Matching

1. ripgrep finds candidate lines with a tag regex built from `todoforge.general.tags` (`utils/regexBuilder`).
2. `parseLine` checks that the tag is in a real comment for the file's language (`syntax/languages`, `syntax/commentContext`), so strings and identifiers are skipped.
3. Strict tags (`NOTE`, `BUG`, `REVIEW`, `OPTIMIZE` by default) need `:` or `(` after them.
4. Inline metadata in parentheses is parsed (`syntax/metadata`).
5. In C#-family files, `NotImplementedException`, `[Obsolete]` and `#warning` are added as code markers when they are real code.

A custom regex (`todoforge.regex.custom`) replaces steps 2–4; it is ignored in untrusted workspaces.

## Notebooks

ripgrep finds `.ipynb` files with a candidate line; `scanning/notebook` (pure) then reads the file's JSON once, takes the source of every code and markdown cell (outputs and raw cells are ignored) and runs `parseLines` per cell with a syntax path from the cell language (`python` → `cell.py`, markdown → `cell.md`). A notebook TODO has `cell` (0-based index, the same index VS Code uses) and a line relative to that cell; its `uri` is the notebook file. Open notebooks are rescanned from their cells on `onDidChangeNotebookDocument` (debounced). `features/notebooks` maps cell document URIs (`vscode-notebook-cell:`) to the notebook and cell, so `controller.matchesFor` serves highlights, hovers, quick fixes and CodeLens in cells, and opens the cell document for edits. Git line sets describe JSON lines, so `gitContext` gives notebook TODOs no change or blame info, and Problems skips them.

## Git

`gitService` runs `git -c core.quotepath=off -c color.ui=false …` with `execFile` (no shell). Used commands:

- `diff HEAD --unified=0 --find-renames --find-copies` and `ls-files --others --exclude-standard` for uncommitted TODOs
- `merge-base` + `diff <base> --unified=0 --find-renames --find-copies` for TODOs on this branch
- `blame --line-porcelain -L n,n --contents -` for author and age (dirty buffers included)
- `check-ignore --stdin` to filter watcher events

Rename and copy detection is on, so a moved file only contributes lines that were actually added, not TODOs that merely changed path. Diff line numbers describe the saved file. While a buffer has unsaved edits, `gitContext` keeps an edit log per file (`git/lineMap`) and maps the diff's line sets onto the live buffer: lines after an edit shift, edited lines count as changed. The log is cleared on save or revert and settled when a fresh diff arrives.

The base branch is `todoforge.git.baseBranch` or the first of `origin/HEAD`, `main`, `master`, `develop` that exists. Git is off in untrusted workspaces.

## Storage

| What | Where |
| --- | --- |
| Pins, muted TODOs, current filter, My TODOs toggle | `ExtensionContext.workspaceState` |
| Last scan result (`index-v2.json`, at most 20,000 TODOs and 8 MB) | `ExtensionContext.storageUri` (per workspace, outside the repo) |
| Saved views, AI consent | `ExtensionContext.globalState` |
| Settings | VS Code settings (`todoforge.*`) |

Nothing is written to the repository unless the user edits a TODO or exports a view.

## Saved index

`scanning/indexCache` writes the index to `index-v2.json` in the extension's workspace storage, atomically (temp file + rename), 5 seconds after the last change and on deactivate. The file carries a format version and a key: a hash of the extension version, parse options, scan mode, include/exclude globs, `.gitignore` use, size limit, workspace folders and trust. On start the engine reads it before the first scan; if the key matches, the tree shows it immediately and the scan replaces it. Any other key, a malformed entry, more than 20,000 TODOs or more than 8 MB means no restore. Only workspace scan modes are saved.

## Tree updates

The controller rebuilds the grouped tree on every update, but `TodoTreeProvider` does not repaint all of it. `tree/treeDiff` signs every node (its rendered content and its child ids) and compares with the previous tree: only nodes whose content or children changed are refreshed, and a refreshed node's subtree is not listed again. The provider keeps one element object per node id and swaps the node inside it, because VS Code identifies tree elements by object identity. A full refresh is used when the top level changes, settings change, the size bucket that decides expanded/collapsed defaults changes, or more than 300 nodes changed. Multi-select (`canSelectMany`) passes the clicked item and the selection to commands; `controller.matchesFromArgs` applies the command to every selected TODO, and metadata edits go through one `WorkspaceEdit`.

## Webview

The Insights panel builds a full HTML string with a nonce-based CSP (`default-src 'none'`, no `unsafe-inline`). Bar sizes are CSS classes because inline `style` attributes would be blocked. Links post a message back to open the TODO.

## Packaging

`scripts/package.mjs` builds one VSIX per VS Code target into `vsix/<version>/` and copies only that platform's ripgrep into `bin/<platform>-<arch>/`. There is no `web` target: TodoForge needs ripgrep and git on a real file system. `scanning/rgPath` looks there first, then in `node_modules/@vscode/ripgrep-*` during development. See [release.md](release.md).

## Chat tools

`features/chatTools` registers `todoforge_listTodos`, `todoforge_listChanges` and `todoforge_getTodo` with `vscode.lm.registerTool`. The API arrived in VS Code 1.95 and TodoForge supports 1.90, so it is feature-detected and typed locally; nothing is registered on older versions. The tools are opt-in (`todoforge.ai.chatTools`, default `false`). Each call checks workspace trust and the setting (the `when` clause in `package.json` also hides the tools). The tools read the unmuted index plus git change sets and blame. The pure logic (filters, limits of 50/200 items, 200 characters per text and 24,000 characters in total) is in `tools/todoTools` and unit tested.
