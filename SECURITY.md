# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use GitHub's private reporting on this repository (**Security → Report a vulnerability**). You will get an answer within a week.

## What TodoForge does on your machine

- Runs the bundled `ripgrep` binary to read files in your workspace.
- Runs local, read-only `git` commands (`diff`, `ls-files`, `merge-base`, `blame`, `check-ignore`) with `execFile`, never through a shell. It never fetches, pulls or pushes.
- Writes to your files only when you ask: toggle a checklist item, snooze, set a date or priority, assign, remove a TODO, add a TODO, or export a view.
- Stores pins, muted TODOs, the filter, saved views and the last scan result (TODO lines and their metadata, so the tree opens instantly) in VS Code's extension storage, outside your repository.

## What it does not do

- No network requests, telemetry, analytics, accounts or sign-in by default. The one exception is GitHub `api` mode, below, which you turn on yourself.
- No remote content in webviews: the Insights panel, the issue view and the project board use a nonce-based Content Security Policy with `default-src 'none'`. Only images from `https:` load in the issue view and the board.

## GitHub `api` mode

Off by default (`todoforge.github.mode` is `browser`). With `api`:

- TodoForge uses the GitHub sign-in VS Code already manages (`vscode.authentication`, scope `repo`, and `project` only when a GitHub project is used). It never sees a password, never stores a token and has no account of its own. Sign out from VS Code's Accounts menu.
- It calls the GitHub REST and GraphQL APIs of github.com or your GitHub Enterprise Server (`github-enterprise.uri`), and no other host, only when you create, view or change an issue, open a project board, or when sync runs. [docs/github-issues.md](docs/github-issues.md) lists every request.
- Issue text from GitHub is shown escaped; issue and comment bodies are GitHub's sanitized HTML, cleaned once more (no scripts, frames, forms, event handlers, inline styles or script links).
- It is off in untrusted workspaces, and `todoforge.github.mode` and `todoforge.github.repository` from an untrusted workspace are ignored.

## Untrusted workspaces

In Restricted Mode TodoForge scans and highlights, but:

- git integration is off,
- GitHub `api` mode is off (**Create GitHub Issue…** opens the browser form),
- `todoforge.regex.custom` and `todoforge.git.baseBranch` from the workspace are ignored,
- AI help is off.

## AI

`todoforge.ai.enabled` is off by default. When on, **Explain TODO with AI** asks for consent once and sends the TODO text and a few surrounding lines to the chat model you choose through VS Code's Language Model API. TodoForge does not contact any service itself.

## Supported versions

Security fixes go into the latest release.
