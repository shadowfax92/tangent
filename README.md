# Tangent for Mac

Tangent puts your AI conversations on a canvas. Ask Claude and Codex the same question and compare their answers side by side. Follow up on either answer, or draw arrows from both into your next question.

![A sample mystery board. Fictional replies from Claude and Codex connect to one follow-up asking if the lighthouse beam spells out the next logbook entry.](docs/images/lighthouse.webp)

## Quick start

Tangent requires an **Apple Silicon Mac running macOS 13 or later**. The app is **unsigned and unnotarized**. If you have a DMG, [verify and install it](#installing-a-release).

To build from source, you’ll need arm64 Node.js 24 or newer, npm and the Xcode Command Line Tools. Quit Tangent if it’s open, then run these commands from the repository root.

```sh
npm ci
make install
```

Open **Tangent** from Applications.

## Your first board

The first time you open Tangent, you’ll see a blank board. Tangent saves your work on your Mac. You can write and connect notes without signing in.

1. **Start a block.** Double-click the canvas, type a prompt and press **Esc**. Try “Write the first line of a mystery set in a lighthouse.”
2. **Ask an agent.** Below the block, select one or more [agents you’ve set up](#set-up-an-agent) and click **Run**. Pick two to compare their replies.
3. **Follow a branch.** Select a reply and press **Tab**. Type a follow-up and press **Esc**. Replies default to one card. Ask “break it down” to split a reply into separate cards.
4. **Combine replies.** If you ran two agents, press **A** and drag from the other reply to your follow-up. Press **V** to switch back to the selection tool.

Select the follow-up and press **P** to see the blocks that give it context. You can move them anywhere on the canvas without changing that context.

## Set up an agent

For **Native** login, install and sign in to the command-line tool for Claude (`claude`), Codex (`codex`) or `agy`. If you use Ark, you can choose a configured profile instead.

Claude and Codex also need Node.js on your `PATH`. If installation changed your `PATH` while Tangent was open, quit and reopen the app.

Press **⌘,** to open **Agent settings** and choose your login. Leave **Provider default** selected or use **Load models** to see the available choices, then click **Save**.

**Before you run an agent**, check what you’re sharing. Agents can send prompts and context to their providers. Tangent automatically approves tool requests during a run. Agents start in the board’s folder by default. To change it, open the board’s **…** menu and choose a folder under **Works in**.

## Local development

With the [Quick start](#quick-start) prerequisites, run `npm ci` once after checkout. Type `make` to see the commands.

- `npm run dev` opens a temporary board with scripted replies. You can try the canvas without signing in.
- `make build` builds the renderer and Electron entry points.
- `npm run check` runs TypeScript, lint, unit tests and end-to-end tests.
- `make package` creates `dist/Tangent-darwin-arm64/Tangent.app`.
- Quit Tangent and run `make install` to build, validate and install in `/Applications`. To try it elsewhere, run `make install INSTALL_DIR="$(mktemp -d)"`.

Install needs a writable destination that supports atomic directory exchange. It checks for a running copy at that destination before building and again before replacement. Keep the app closed throughout. The command prints the previous bundle's backup path on replacement. Boards and profiles stay in place. These commands leave the release version unchanged.

## Installing a release

Keep `Tangent-X.Y.Z-mac-arm64.dmg`, `release.json` and `SHA256SUMS` together. In that folder, run the following command and check that both files report `OK`.

```sh
shasum -a 256 -c SHA256SUMS
```

The JSON records the commit, version, architecture and app tree digest. The separate `Tangent.app` is the tested copy for local use.

The app is **unsigned and unnotarized**. Gatekeeper may block a download. Use a [local source build](#quick-start) or wait for a signed release if macOS requires one. On a Mac that permits it, quit Tangent, open the DMG, drag Tangent to Applications and eject the image.

<details>
<summary><strong>For maintainers · Prepare a release and optional GitHub draft</strong></summary>

## Prepare a release

Start on a clean branch with the changes to ship. If using a shared repository, fetch its tags first. Use one checkout as release authority and keep the local tags and original assets.

```sh
make bump                         # patch by default, or BUMP=minor / BUMP=major
git diff -- package.json package-lock.json
git commit -m "Release Tangent $(node -p 'require("./package.json").version')" -- package.json package-lock.json
make release REV="$(git rev-parse HEAD)"
```

Use the full commit that raises the stable version. The release command checks the version against the parent and existing tags. It extracts that commit into a fresh directory, runs `npm ci`, `npm run check`, `npm run dist` and the packaged Playwright suite, then verifies the read-only disk image against the tested app. It creates a local `vX.Y.Z` tag and never pushes or uploads.

The output is `dist/releases/vX.Y.Z-<full-commit>/`. Set `RELEASE_DIR=/absolute/path` to choose a parent outside the checkout. Retry a failed test or build with the same release command. Existing versions are refused. Reuse successful output since rebuilding a disk image can change its bytes.

After an interruption, first confirm no release or install is active. Remove only the stale empty lock directory named in the error with `rmdir`. Check the tag and output before retrying. If an untagged output remains, move it aside for inspection. Keep any previous app backup until you have verified the replacement.

Share the [three release files](#installing-a-release) together.

## Optional GitHub draft

Only after approval, select the remote and matching GitHub repository explicitly. Confirm the push URL and repository are the intended destination. From the release commit, with the default output directory, run the following in a shell with `remote` and `repo` set (`repo` is `OWNER/REPO`).

```sh
git remote get-url --push "${remote:?choose a remote}"
gh repo view "${repo:?choose OWNER/REPO}"
```

```sh
(
  set -e
  rev=$(git rev-parse HEAD)
  version=$(node -p 'require("./package.json").version')
  tag="v$version"
  test "$(git rev-parse "refs/tags/$tag^{commit}")" = "$rev"
  cd "dist/releases/$tag-$rev"
  shasum -a 256 -c SHA256SUMS
  git push "$remote" "refs/tags/$tag:refs/tags/$tag"
  gh release create "$tag" --repo "$repo" --verify-tag --draft --title "Tangent $version" \
    --notes "Apple Silicon only. Unsigned and unnotarized. Gatekeeper may block this download." \
    "Tangent-$version-mac-arm64.dmg" release.json SHA256SUMS
)
```

Review the [GitHub draft](https://cli.github.com/manual/gh_release_create) and the destination before publishing. Stop on a conflict. Never force a tag or replace an existing asset.

</details>
