# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use GitHub's private reporting on this repository (**Security → Report a vulnerability**). You will get an answer within a week.

## What TodoForge does on your machine

- Runs the bundled `ripgrep` binary to read files in your workspace.
- Runs local, read-only `git` commands (`diff`, `ls-files`, `merge-base`, `blame`, `check-ignore`) with `execFile`, never through a shell. It never fetches, pulls or pushes.
- Writes to your files only when you ask: toggle a checklist item, snooze, set a date or priority, assign, remove a TODO, add a TODO, or export a view.
- Stores pins, muted TODOs, the filter, saved views and the last scan result (TODO lines and their metadata, so the tree opens instantly) in VS Code's extension storage, outside your repository.

## What it does not do

- No telemetry or analytics. No network requests, accounts or sign-in by default.
- Opt-in exception: with `todoforge.github.mode` set to `api` (default `browser`), TodoForge calls the GitHub API (github.com, or your GitHub Enterprise server) with the GitHub sign-in VS Code already has. It asks only for the `repo` scope, plus `project` when you set a GitHub project. It never stores a token. Requests happen only when you create an issue, open an issue or the project board, sync, save a file with linked TODOs, or focus the window. Off in untrusted workspaces.
- No remote scripts in webviews: the Insights panel, the issue view and the project board use a nonce-based Content Security Policy with `default-src 'none'`. The issue view shows the HTML GitHub renders and sanitizes for issue bodies and comments, and allows images over https.

## Untrusted workspaces

In Restricted Mode TodoForge scans and highlights, but:

- git integration is off,
- `todoforge.regex.custom` and `todoforge.git.baseBranch` from the workspace are ignored,
- AI help is off.

## AI

`todoforge.ai.enabled` is off by default. When on, **Explain TODO with AI** asks for consent once and sends the TODO text and a few surrounding lines to the chat model you choose through VS Code's Language Model API. TodoForge does not contact any service itself.

## Supported versions

Security fixes go into the latest release.
