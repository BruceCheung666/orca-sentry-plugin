# Release checklist (plugin release and catalog listing)

A release is made by hand by the coordinator, on the owner's word. The model is [ADR 0002](../decisions/0002-release-model.md)
(changesets → `node tools/release.mjs --git` → push `main` → the tag is made by CI, ORC-57); the roles and the push rule —
[coordinator.md](coordinator.md) §4. This file is the order of steps and the checks that stop a bad tag: the Orca community catalog (orca.dev) indexes public repositories with the
topic `orca-plugin` and a `vX.Y.Z` tag about every 30 minutes, and **the first version it sees wins** — a published tag cannot be
taken back (we already had to move a tag three times; see "Wrong version in the listing"). Facts about the listing process —
[the competitor study](../research/2026-12-18-frankgraave-orca-sentry.md), section "Listing process".

## 0. Prerequisites (once per release, before touching anything)

- `main` is clean and green: `git status --porcelain` is empty, `bun install && bun run format && bun run check`.
- `.changeset/` holds the changesets of everything to be released (ADR 0002 §2); check that the manifest version and the top `CHANGELOG.md` section are what the release should bump from (now 1.0.0).
- The repository stays public, with a licence and the topic: `gh repo view mrakofff/orca-sentry-plugin --json visibility,licenseInfo,repositoryTopics`
  must show `PUBLIC`, `mit` and `orca-plugin`.
- The owner said "release" and named the push of `main` explicitly: the push of the version commit **is** the release — CI makes the
  tag from it (coordinator.md §4).

## 1. Listing images (only when the UI changed or an image is missing)

Limits (the manifest `cover` and `screenshots`; `orca plugin validate` is documented to check only that the files the manifest names
exist and load — the sizes below are the catalog's rules and are checked by hand):

| Image | Limits |
|---|---|
| cover `assets/cover.png` | 16:10, at least 800×500, ≤ 1024 KB, the word "Unofficial" on it |
| screenshots `assets/screenshots/*.png` | each at least 1280×800, ≤ 1536 KB; at most 6; ≤ 8 MB in total; **fictional data only** |

Check the sizes before tagging (the current files are 1600×1000); `node tools/screenshots.mjs --check` does the screenshots part
(sizes, bytes, count, total, the manifest list) without Orca, the commands below also cover the cover:

```bash
file assets/cover.png assets/screenshots/*.png          # dimensions
ls -l assets/cover.png assets/screenshots/*.png         # bytes: cover ≤ 1048576, each screenshot ≤ 1572864
cat assets/screenshots/*.png | wc -c                    # the screenshots together ≤ 8388608
```

Look at every image once (Read the PNG): no real organization, project, user, host or token — the demo data is "Acme Demo" /
`acme-demo` on `127.0.0.1` (a fake Sentry), see below. Never put real owner data or a real Sentry into a screenshot.

### The cover

`assets/cover-base.png` (1600×1000: icon, title, "Unofficial plugin", a demo screenshot below) is the input; the header with the
feature list and icons is redrawn over it. macOS only, not part of the plugin or the gate:

```bash
swift tools/cover-header.swift assets/cover-base.png assets/cover.png
```

The script header (`tools/cover-header.swift`) holds the layout details. To change the feature list edit `FEATURES` in the script.

### The screenshots

The files `sidebar-dark|sidebar-light|tab-dark|tab-light|assign-light.png` are 1600×1000 pictures of the real plugin pages (sidebar
list, card, connections; the full-screen tab; the Assign menu) drawn with the fictional "Acme Demo" organization: a local fake Sentry
on `127.0.0.1` (connections "Acme (full access)" / "Acme (read-only)"). **One command regenerates all of them**; the scenario list is
data in `tools/screenshots/scenarios.mjs` (a new picture = one more entry), the fake's data in `tools/screenshots/demo-data.mjs`.

```bash
node tools/screenshots.mjs --check     # no Orca: validates the scenarios and the files on disk against the limits above
node tools/screenshots.mjs --out-dir .tmp/shots   # a trial run into a scratch folder (the path is relative to the repository root)
node tools/screenshots.mjs --overwrite            # replaces assets/screenshots/*.png — only before a release, on purpose
```

Without `--overwrite` the script **refuses** to start when a target file already exists in the output folder (checked before anything
is launched), so a plain run never touches `assets/`; the usual check of a change is a run with `--out-dir`.

Prerequisites of a live run (the script checks them and fails with this list; it never loads or unloads the plugin itself):

1. `node tools/build.mjs` — the panel pages are not in git and the script serves the built ones.
2. The plugin loaded as a dev plugin **from this folder**: `orca plugin dev load . --approve <fp>` (needs the shared dev slot and the
   owner's fingerprint; pitfalls: one dev folder per key `local.sentry`). Afterwards `orca plugin dev unload local.sentry`.
3. The dev plugin's **connection list** is empty (the dev load shares the owner's `local.sentry` storage; the connections screen would
   show owner connections). The script checks only that list — not the rest of the storage (settings, notification state, links) —
   and refuses otherwise; `--allow-foreign-connections` overrides it only when no scenario shows the connections screen.
4. Orca's window visible with the repository's workspace active (`orca worktree activate`): the browser tab of the harness scenarios
   needs it. The script gives the tab a 1600×1000 viewport and compensates the browser's own page zoom, so the window size does not
   matter beyond that. (A `shot`-mode scenario is the opposite: its `--theme` applies only with the window hidden or minimized, so no
   scenario uses that mode now.)

What it does: starts the fake Sentry and the harness server on 127.0.0.1, saves two connections against the fake (random ids, used
explicitly; the owner's active connection is restored), shoots every scenario, and checks the limits (≥ 1280×800, ≤ 1536 KB each,
≤ 6 files, ≤ 8 MB in total). The files are written to the output folder only when every scenario and every limit passed. At the end it
closes its browser tabs, deletes the connections that appeared during the run (also on Ctrl-C/SIGTERM/SIGHUP or a failed save) and
stops both servers. The harness server answers only a whitelist of read handlers on a random per-run path.

Two modes, chosen per scenario (`mode`): `harness` — a page of ours draws the built panel page(s) in an iframe with a stub
`window.orca` (the `plugin.request` calls go to the real worker through `orca plugin dev request`), in Orca's embedded browser
(`orca tab create/viewport/wait/eval/screenshot/close`): this gives the **light theme** (`plugin shot --theme light` does not repaint
html panels), clicks (card, connections, Assign menu) and the side-by-side composition in one go. `shot` — `orca plugin shot` of the real
panel/editor in Orca's own theme (`--act`, `--window` and computer-use are not used).

Look at every image once (Read the PNG) after a run, then rerun the size checks above and update `alt`/`caption` in the manifest if the
picture changed. Regenerate only before a release, after the UI changed.

## 2. The release (coordinator, on the owner's word)

1. `git status --porcelain` empty, on `main`, up to date.
2. **Preview**: `node tools/release.mjs --dry-run` — read the level, the version and the CHANGELOG section; check the texts are English
   and correct.
3. **Preflight (warnings are errors) — local only.** Orca has no strict flag: `orca plugin validate` exits 0 even with warnings, so
   `release.mjs --git` runs `orca plugin validate . --json` on a trial release commit and refuses on `valid: false`, any
   `errors` or any `warnings` (`assertCleanValidation`, tested without Orca). It then runs `orca plugin release-entry .`. **CI cannot
   repeat this** (there is no Orca CLI in Actions) **and cannot see whether it was run** — a clean preflight is the releaser's duty
   before the push: after it the tag is made by CI whatever Orca would have said. To see the same thing earlier (pages built,
   `node tools/build.mjs`):
   ```bash
   orca plugin validate . --json     # ok: true, valid: true, errors: [], no "warnings" anywhere
   orca plugin check .               # renders components panels / statically checks the custom editor; runs our code unsandboxed
   ```
   (`release-entry` needs the built pages **committed** at HEAD, so before the trial commit exists it fails with "HEAD has no
   installable release" — that is expected; `release.mjs` runs it on the trial commit.)
4. **Release (local)**: `node tools/release.mjs --git` — applies the changesets (version in `orca-plugin.json`, `CHANGELOG.md`), makes the
   version commit `release: vX.Y.Z` on `main`, then the preflight of step 3 on a trial release commit (detached HEAD, discarded, **no
   tag**). On a refusal the version commit stays on the branch and the changesets are already applied (deleted), so a plain rerun of
   `release.mjs --git` would fail. The only way back: with the owner's consent `git reset --hard HEAD~1` (restores the changesets and the
   old version), fix the cause, rerun.
5. **Push `main` only**, after the owner's word: `git push origin main`. **Do not push a tag** — CI makes it (step 6). Never
   `git push --tags`, `--all` or `--mirror` (the local repo has `refs/orca/checkpoints/*` that must not leave the machine), and never
   a `--force` / tag move.
6. **GitHub Actions** (`release.yml`, push to `main`): `gh run list --workflow release --limit 3`, then `gh run watch <id>`. When the
   manifest version has no tag `vX.Y.Z` yet, the run: `bun run check:ci` (build → biome → tests) → build commit `release: bundle vX.Y.Z`
   on a detached HEAD (by the github-actions bot, the same tree as the local trial commit) → annotated tag → push of that one tag →
   GitHub Release from the `## X.Y.Z` section of `CHANGELOG.md`. A push without a new version ends in the `plan` step. A rerun is safe:
   the tag on the same history is kept and only a missing Release is created; a tag on a foreign commit fails the run (nothing is moved).
   After the run: `gh release view vX.Y.Z` — the notes are right, no assets (the pages are in the tag).
   If a check fails, **no tag exists**: fix on `main`, the next push repeats the run (the version stays the same, no new release commit).
7. **The catalog entry**: `orca plugin release-entry .` prints the `releases` entry (hashes of the committed files). It reads HEAD, so run it
   on the tag commit: `git fetch origin tag vX.Y.Z && git switch --detach vX.Y.Z && orca plugin release-entry . ; git switch main && node tools/build.mjs`
   (the pages are not in `main`: switching removes the built pages from disk, so rebuild them for dev). Check the version and that the entry
   lists both panel pages.
8. **The listing** — after 30–60 minutes check the orca.dev page of the plugin: the name "Sentry Integration for Orca", the version,
   the cover, all screenshots, the description, the capabilities list, "Unofficial". Also try
   `orca plugin install mrakofff/orca-sentry-plugin@vX.Y.Z` into a scratch Orca if the owner wants an installation check.
9. Tell the owner: the tag, the release URL, the listing state. Linear: the release ticket → Done with a short comment.

On GitHub: the tag ruleset `protect-release-tags` (`refs/tags/v*`) forbids only deletion and non-fast-forward updates, so creating a
new tag needs no bypass. The repository's default `GITHUB_TOKEN` permission is read, hence `release.yml` declares `contents: write`
explicitly in the `publish` job (the only one). The first real run on GitHub is unverified; if the tag push fails, the run is red with no
tag and no Release — fix the cause and rerun the run.

## Wrong version or broken page in the listing

The first version seen under a tag wins, so a wrong listing cannot be fixed by moving the tag (that is how we got three moved tags).
**Do not move, delete or re-push the tag and do not delete the GitHub Release.** Stop and ask the owner: the usual cure is a new
patch release `vX.Y.(Z+1)` through the same checklist; deleting a listed tag is the owner's separate decision.

## Workflow summary (for quick reference)

`changesets in main` → `images checked` → `release.mjs --dry-run` → `release.mjs --git` (version commit + local preflight, no tag) →
owner's word → `git push origin main` (only) → `release.yml`: checks → build commit → tag → GitHub Release → `release-entry` on the
tag → orca.dev after 30–60 minutes.
