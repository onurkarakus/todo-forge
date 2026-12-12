# Releasing

Nothing in this repo publishes automatically. These steps are for the maintainer.

## Release workflow

[`.github/workflows/release.yml`](../.github/workflows/release.yml) runs only when you start it: **Actions > Release > Run workflow**, on `main`. It never runs on a push or a tag, uses no store token and publishes nothing to the Visual Studio Marketplace or Open VSX.

| Mode | What it does |
| --- | --- |
| `dry-run` (default) | Checks that `package.json`'s version has a dated `CHANGELOG.md` section, runs types, lint, unit and integration tests, builds the 10 VSIX files and checks each carries the right ripgrep. The files are on the run page under **Artifacts** for 30 days. |
| `release` | The same, then tags `v<version>` on the commit it ran on and creates the GitHub Release: title `TodoForge <version>`, notes from the `CHANGELOG.md` section, the 10 VSIX files attached. An odd minor version is marked as a pre-release. It stops if the tag already exists or the run is not on `main`. |

`node scripts/release-notes.mjs [version]` prints the notes it uses.

Each release:

1. On a branch: raise `version` in `package.json`, add `## [x.y.z] - YYYY-MM-DD` to `CHANGELOG.md`, go through [Before a release](#1-before-a-release), merge.
2. Run the workflow on `main` with `dry-run`. When it is green, run it again with `release`.
3. Download the VSIX files from the GitHub Release.
4. Upload them to the Visual Studio Marketplace and Open VSX ([Publish](#4-publish-maintainer-only)). Upload every platform file, not only the universal one.
5. Check that both listings show the new version for your platform.

## 1. Before a release

- [ ] `npm run check-types && npm run lint && npm test`
- [ ] `xvfb-run -a npm run test:integration` (or run it on a desktop)
- [ ] `npm run perf`; update [perf-notes.md](perf-notes.md) if numbers moved
- [ ] `npm run l10n`; every new string is in `l10n/bundle.l10n.tr.json`
- [ ] Bump `version` in `package.json`; add a dated section to `CHANGELOG.md`
- [ ] Re-take screenshots if the UI changed ([testing.md](testing.md#screenshots))
- [ ] Update the listing texts in [marketplace/](marketplace/)

### Versions

Use `major.EVEN_MINOR.patch` for stable releases and `major.ODD_MINOR.patch` for pre-releases (`vsce publish --pre-release`), as the VS Code docs recommend. VS Code updates users to the highest version, so a pre-release must never get a higher number than the next stable you plan to ship on the other track.

## 2. Build the VSIX files

```sh
npm run package:platforms           # all targets + universal into vsix/<version>/
node scripts/package.mjs win32-x64  # one target
```

Targets: `win32-x64`, `win32-arm64`, `linux-x64`, `linux-arm64`, `linux-armhf`, `alpine-x64`, `alpine-arm64`, `darwin-x64`, `darwin-arm64`, plus `universal` (all ripgrep binaries, for Open VSX users on other platforms). Each platform VSIX is about 2–3 MB because it carries one ripgrep binary in `bin/<platform>-<arch>/`.

1.2.0 sizes:

| VSIX | Size | ripgrep |
| --- | --- | --- |
| `linux-x64`, `alpine-x64` | 3.09 MB | `bin/linux-x64/rg` (static) |
| `win32-x64` | 2.85 MB | `bin/win32-x64/rg.exe` |
| `linux-arm64`, `alpine-arm64` | 2.83 MB | `bin/linux-arm64/rg` (static) |
| `darwin-x64` | 2.71 MB | `bin/darwin-x64/rg` |
| `win32-arm64` | 2.71 MB | `bin/win32-arm64/rg.exe` |
| `darwin-arm64` | 2.66 MB | `bin/darwin-arm64/rg` |
| `linux-armhf` | 2.49 MB | `bin/linux-arm/rg` |
| `universal` | 14.94 MB | all seven |

There is no `web` target: TodoForge needs ripgrep and git on a real file system.

To run the integration tests against a built package instead of the source tree, unpack it and point the runner at it:

```sh
mkdir /tmp/tf && unzip -q vsix/1.2.0/todoforge-linux-x64-1.2.0.vsix -d /tmp/tf
TODOFORGE_IT_EXTENSION=/tmp/tf/extension xvfb-run -a npm run test:integration
```

`npm run package:vsix` builds only the universal VSIX. Do not package with `--no-dependencies` by hand: the script stages the ripgrep binaries, a plain package would ship without them.

Check a package before publishing: `unzip -l vsix/1.2.0/todoforge-linux-x64-1.2.0.vsix | grep bin/` must list exactly one `rg` (or `rg.exe`) for that platform.

Smoke-test one: `code --install-extension vsix/1.2.0/todoforge-linux-x64-1.2.0.vsix`.

## 3. README images

The Marketplace page does not serve images from the VSIX. `vsce` rewrites relative links in `README.md` to the GitHub repository in `package.json` (`main` branch).

**The repository is private today, so those links will not load on the Marketplace.** Pick one before publishing:

- make `onurkarakus/todo-forge` public (simplest), or
- host `media/` somewhere public over https and package with
  `vsce package --baseImagesUrl https://<host>/todo-forge/media/..`
  (adjust so `media/screenshots/demo.gif` resolves).

Images must be https and PNG, JPG or GIF. SVG images are rejected except badges from trusted providers. The icon must be a PNG (`media/icon.png`, 256×256).

## 4. Publish (maintainer only)

### Visual Studio Marketplace

Azure DevOps global personal access tokens are being retired: the VS Code publishing docs say December 1, 2026; the Azure DevOps blog says existing global PATs stop on January 27, 2027. Do not build a release process on a global PAT.

Recommended: **Trusted Publishing** from GitHub Actions or Azure Pipelines with federated identity (no stored secret). Follow "Secure automated publishing to Visual Studio Marketplace" in the VS Code docs: create a Trusted Publishing policy for the publisher `onurkarakus`, give the job `id-token: write`, and publish the per-platform VSIX files with `vsce publish --packagePath vsix/*.vsix` using the OIDC option the docs describe. For a private repo, run the workflow within 48 hours of creating the policy.

Manual alternative: upload each VSIX on the publisher management page (https://marketplace.visualstudio.com/manage).

Note: TodoForge itself has no CI features. The Release workflow only builds and attaches the files; it holds no Marketplace or Open VSX token.

### Open VSX

```sh
npx ovsx create-namespace onurkarakus -p <token>   # once
npx ovsx publish vsix/1.2.0/todoforge-linux-x64-1.2.0.vsix -p <token>
# repeat for each platform target; the target is read from the VSIX
```

The namespace must be claimed (verified) to remove the "unverified" warning.

### Verified publisher

The blue check on the Marketplace needs a verified domain and a publisher that has been active for at least six months. Plan for it after the first releases.

## 5. After a release

- The Release workflow in `release` mode created the tag and the GitHub Release. Without it: `gh release create v1.2.0 vsix/1.2.0/*.vsix --title "TodoForge 1.2.0" --notes-file <notes>`.
- Check the Marketplace page renders the GIF and screenshots.
- Watch the Q&A and issues for the first week.
