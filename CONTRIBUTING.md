# Contributing

Thanks for helping. TodoForge is an **editor-only** extension for individual developers: offline, no telemetry, no account. Please keep proposals inside that scope. Team dashboards, CI checks, a CLI, SARIF output or sync with other issue trackers are out of scope. GitHub `api` mode is the one opt-in integration; see [docs/github-issues.md](docs/github-issues.md).

## Setup

```sh
git clone https://github.com/onurkarakus/todo-forge.git
cd todo-forge
npm install
npm run compile
```

Press **F5** in VS Code to start an Extension Development Host. **Run Extension (sample project)** opens `test/fixtures/sample`, a small project with TODOs in many languages, and **Run Extension (multi-root: root-a + root-b)** opens a two-folder workspace. The Run and Debug view also has **Unit Tests (all)**, **Unit Tests (current file)** and **Integration Tests**, so breakpoints work in tests too.

After every `git pull`, run `npm install` again: dev dependencies such as `@types/vscode` change between versions, and stale `node_modules` show up as false errors in the Problems panel (for example `Property 'lm' does not exist on type 'typeof import("vscode")'`). The repo's `.vscode/settings.json` makes VS Code use the project's own TypeScript (`node_modules/typescript`) instead of the editor's bundled one, so Insiders builds with a newer TypeScript don't report different errors than `npm run check-types`.

## Before you open a pull request

```sh
npm run check-types
npm run lint
npm test
xvfb-run -a npm run test:integration   # or without xvfb on a desktop
```

- Add or update unit tests next to the code you change. Pure logic must not import `vscode`.
- New user-visible strings go through `vscode.l10n.t(...)`. Run `npm run l10n` and add the Turkish text to `l10n/bundle.l10n.tr.json`. Manifest strings go into `package.nls.json` and `package.nls.tr.json`.
- New settings: describe them in `package.nls.json`, add a default in `src/config/defaults.ts`, and list them in the README if users are likely to change them.
- Update `CHANGELOG.md` under an "Unreleased" heading.
- Use conventional commits (`feat:`, `fix:`, `perf:`, `docs:`, `refactor:`, `test:`, `chore:`).

Read [AGENTS.md](AGENTS.md) for code style and [docs/architecture.md](docs/architecture.md) for how the pieces fit.

## Reporting bugs

Include your VS Code version, OS, the TodoForge version, a small file that shows the problem, and anything relevant from the **TodoForge** Output channel.

## Translations

Turkish and English ship today. To add a language, copy `package.nls.json` to `package.nls.<locale>.json` and `l10n/bundle.l10n.json` to `l10n/bundle.l10n.<locale>.json` and translate the values. `src/manifest.test.ts` checks that keys and placeholders match.
