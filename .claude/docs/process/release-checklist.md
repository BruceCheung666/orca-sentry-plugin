# Release checklist (plugin release and catalog listing)

A release is made by hand by the coordinator, on the owner's word. The model is [ADR 0002](../decisions/0002-release-model.md)
(changesets → `node tools/release.mjs --git`); the roles and the push rule — [coordinator.md](coordinator.md) §4. This file is
the order of steps and the checks that stop a bad tag: the Orca community catalog (orca.dev) indexes public repositories with the
topic `orca-plugin` and a `vX.Y.Z` tag about every 30 minutes, and **the first version it sees wins** — a published tag cannot be
taken back (we already had to move a tag three times; see "Wrong version in the listing"). Facts about the listing process —
[the competitor study](../research/2026-12-18-frankgraave-orca-sentry.md), section "Listing process".

## 0. Prerequisites (once per release, before touching anything)

- `main` is clean and green: `git status --porcelain` is empty, `bun install && bun run format && bun run check`.
- `.changeset/` holds the changesets of everything to be released (ADR 0002 §2); check that the manifest version and the top `CHANGELOG.md` section are what the release should bump from (now 1.0.0).
- The repository stays public, with a licence and the topic: `gh repo view mrakofff/orca-sentry-plugin --json visibility,licenseInfo,repositoryTopics`
  must show `PUBLIC`, `mit` and `orca-plugin`.
- The owner said "release" and named the push explicitly (a push and a tag are separate words — coordinator.md §4).

## 1. Listing images (only when the UI changed or an image is missing)

Limits (the manifest `cover` and `screenshots`; `orca plugin validate` is documented to check only that the files the manifest names
exist and load — the sizes below are the catalog's rules and are checked by hand):

| Image | Limits |
|---|---|
| cover `assets/cover.png` | 16:10, at least 800×500, ≤ 1024 KB, the word "Unofficial" on it |
| screenshots `assets/screenshots/*.png` | each at least 1280×800, ≤ 1536 KB; at most 6; ≤ 8 MB in total; **fictional data only** |

Check the sizes before tagging (the current files are 1600×1000):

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

The files `sidebar-dark|sidebar-light|tab-dark|tab-light|assign-light.png` are 1600×1000 compositions: the real plugin panels
(sidebar list, card, connections; or the full-screen tab) side by side on a dark gradient, with the fictional "Acme Demo"
organization (connections "Acme (full access)" / "Acme (read-only)" at `127.0.0.1:<port>`, i.e. a local fake Sentry). **No script for
them is in the repository** (added in ORC-33, commit b7edd09; neither the fake Sentry nor the compositing step was saved, so the
exact method is not recorded). What can be reproduced with the tools at hand:

1. Build and load the dev plugin (needs the dev slot and the owner's `--approve <fingerprint>`; see
   [../verification.md](../verification.md), the pitfalls about the shared `local.sentry` storage):
   `node tools/build.mjs && orca plugin dev load . --approve <fp>`.
2. Point a connection at a **fake Sentry on `127.0.0.1`** (organization `acme-demo`, the demo issues). Never connect the owner's real
   connection while shooting; if the dev plugin shares the owner's storage, add the demo connection explicitly and delete it after
   (pitfalls: the dev load works on the same `local.sentry` storage).
3. Capture each panel: `orca plugin shot local.sentry --panel <id> --width <px> --out .tmp/<name>.png`
   (the plugin key, not a path; for the tab `--editor Sentry.sentry`). For html panels `--act` and `--scenario` are refused, and
   `--theme light` does not repaint the frame (pitfalls) — switch the Orca theme in the app for the light shots; `whenHidden: keep`
   panels need a worker event to refresh before a shot (pitfalls, ORC-4).
4. Compose the three frames onto the 1600×1000 canvas by hand and save to `assets/screenshots/`.

Steps 2 and 4 are the gap: a script with a fake Sentry and the composition would make this reproducible (an open question for
the owner, not part of this checklist). After any regeneration rerun the size checks above and update `alt`/`caption` in the
manifest if the picture changed.

## 2. The release (coordinator, on the owner's word)

1. `git status --porcelain` empty, on `main`, up to date.
2. **Preview**: `node tools/release.mjs --dry-run` — read the level, the version and the CHANGELOG section; check the texts are English
   and correct.
3. **Pre-tag validation (warnings are errors).** Orca has no strict flag: `orca plugin validate` exits 0 even with warnings, so
   `release.mjs --git` runs `orca plugin validate . --json` on the release commit and refuses to tag on `valid: false`, any
   `errors` or any `warnings` (`assertCleanValidation`, tested without Orca). It then runs `orca plugin release-entry .`. To see the same
   thing before the release (the pages must be built, `node tools/build.mjs`):
   ```bash
   orca plugin validate . --json     # ok: true, valid: true, errors: [], no "warnings" anywhere
   orca plugin check .               # renders components panels / statically checks the custom editor; runs our code unsandboxed
   ```
   (`release-entry` needs the built pages **committed** at HEAD, so before the release commit exists it fails with "HEAD has no
   installable release" — that is expected; `release.mjs` runs it on the release commit.)
4. **Release**: `node tools/release.mjs --git` — applies the changesets (version in `orca-plugin.json`, `CHANGELOG.md`), makes the
   version commit `release: X.Y.Z` on `main` and the release commit `release: bundle vX.Y.Z` with the built panel pages on a detached
   HEAD, runs the validation of step 3 and creates the annotated tag `vX.Y.Z`. On a refusal there is **no tag**: the version commit stays
   on the branch and the changesets are already applied (deleted), so a plain rerun of `release.mjs --git` would fail. The only way back:
   with the owner's consent `git reset --hard HEAD~1` (restores the changesets and the old version), fix the cause, rerun.
5. **The catalog entry**: `orca plugin release-entry .` prints the `releases` entry (hashes of the committed files). It reads HEAD, so run it
   on the tag commit: `git switch --detach vX.Y.Z && orca plugin release-entry . ; git switch main && node tools/build.mjs` (the pages are
   not in `main`: switching removes the built pages from disk, so rebuild them for dev).
   Check the version and that the entry lists both panel pages.
6. **Push the specific tag only**, after the owner's word: first the branch `git push origin main`, then `git push origin vX.Y.Z`. Never
   `git push --tags`, `--all` or `--mirror` (the local repo has `refs/orca/checkpoints/*` that must not leave the machine), and never
   a `--force` / tag move.
7. **GitHub Actions** (`release.yml`, tag `v*`): `gh run list --workflow release --limit 3`, then `gh run watch <id>`. It verifies the pages are
   committed under the tag and that the manifest version equals the tag, runs `bun run check:ci`, and creates the GitHub Release from the
   `## X.Y.Z` section of `CHANGELOG.md`. Then `gh release view vX.Y.Z` — the notes are right, no assets (the pages are in the tag).
8. **The listing** — after 30–60 minutes check the orca.dev page of the plugin: the name "Sentry Integration for Orca", the version,
   the cover, all screenshots, the description, the capabilities list, "Unofficial". Also try
   `orca plugin install mrakofff/orca-sentry-plugin@vX.Y.Z` into a scratch Orca if the owner wants an installation check.
9. Tell the owner: the tag, the release URL, the listing state. Linear: the release ticket → Done with a short comment.

## Wrong version or broken page in the listing

The first version seen under a tag wins, so a wrong listing cannot be fixed by moving the tag (that is how we got three moved tags).
**Do not move, delete or re-push the tag and do not delete the GitHub Release.** Stop and ask the owner: the usual cure is a new
patch release `vX.Y.(Z+1)` through the same checklist; deleting a listed tag is the owner's separate decision.

## Workflow summary (for quick reference)

`changesets in main` → `images checked` → `release.mjs --dry-run` → `validate --json (no warnings)` → `release.mjs --git`
→ `release-entry` on the tag → owner's word → `git push origin main` + `git push origin vX.Y.Z` → Actions green → GitHub Release →
orca.dev after 30–60 minutes.
