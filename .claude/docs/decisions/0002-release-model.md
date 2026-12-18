# 0002 — Release model: changesets without dependencies

Date: 2026-12-16. Decided by: the owner ("port it in an adapted form, without npm — that was
the whole idea"). Context: in Platform, changes are described by changeset files
(`@changesets/cli`, `bun run release`); when the process was ported this was collapsed to
"the coordinator bumps the version", which lost the principle "a ticket describes the change,
the release assembles the version".

## Decision

1. **One artifact — one version**: `version` in `orca-plugin.json`. Tickets do not touch it.
2. **Changeset in a ticket**: every user-visible or contract-breaking
   change is a file `.changeset/<slug>.md`:
   ```markdown
   ---
   level: minor
   ---

   Issue list with search, filters and cursor pagination.
   ```
   **The changeset and CHANGELOG text is in English** (owner, 2026-12-18): it goes into
   CHANGELOG as is; purely internal changes are marked `(internal, no visible change)`.
   Levels for 0.x: `patch` — bugfix/compatible; `minor` — a new feature or a change of the
   contract of handlers/storage keys/settings; `major` — after 1.0 for breaking changes.
   Purely internal edits (tests, docs, refactoring without a behavior change) —
   no changeset.
3. **Release** — `node tools/release.mjs` (Node, no dependencies): reads
   `.changeset/*.md`, takes the maximum level, bumps `version`, adds to
   `CHANGELOG.md` a section `## X.Y.Z — YYYY-MM-DD` with the descriptions, deletes the applied
   files. `--dry-run` prints the result without writing. With `--git` the script itself makes the commit
   `release: vX.Y.Z` and a local **preflight** on a trial release commit with the panel build (ADR 0011): it refuses on
   `orca plugin validate --json` errors or warnings. **It creates no tag** (ORC-57, owner's decision: the catalog takes the
   first version it sees under a tag, so the tag must not exist before the checks are green). The owner's word → push of `main` only
   (coordinator.md §4); the tag is made by CI, see "Publication". The order of steps and the listing check —
   [process/release-checklist.md](../process/release-checklist.md) (ORC-54).
4. **Acceptance** checks for a changeset in the ticket's diff (coordinator.md §3–4).
5. **The first release is `1.0.0`** (owner, 2026-12-17). The manifest in development stays
   `0.1.0`; before the first release the coordinator adds a `major` changeset ("first
   public MVP release"), and `release.mjs` gives `0.1.0 → 1.0.0`; the accumulated `minor`
   changesets of tickets go into its CHANGELOG section.

## Publication

The repository `https://github.com/mrakofff/orca-sentry-plugin` is public, the whole `main` is published as is — together with `.claude/`
(process docs and hooks), `CLAUDE.md`, `tests/` and `.changeset/` (owner decision, 2026-12-18; nothing is deleted or
moved). The panel build is not in `main` — it is only in the release commit under the tag `vX.Y.Z`. CI — `.github/workflows/`:
`check.yml` (push to `main`, PR) — three parallel jobs: `lint`, `test`, `build`. `release.yml` (ORC-57, push to `main`; the logic is
in `tools/release-ci.mjs`) tags: the `verify` job (`contents: read`) asks the remote whether the manifest version already has a tag
`vX.Y.Z` — if so, the run ends there (a missing GitHub Release is the only thing it still repairs) — otherwise it runs
`bun run check:ci` (aggregate build → biome → tests). Only then the `publish` job (`contents: write`, the only one) makes the build commit
on a detached HEAD (the same code as the local preflight), the annotated tag as the github-actions bot, pushes that one tag (no force) and
creates the GitHub Release: the notes are the `## X.Y.Z` section from `CHANGELOG.md`, no assets. A tag created with `GITHUB_TOKEN` starts no
other workflow, so the Release is made in the same run. Idempotency: a tag on a commit in the history of the pushed commit is kept (a rerun
or a later push does nothing); a tag elsewhere fails the run — a tag is never moved or deleted; the `release` concurrency group
serializes runs. There is no `orca plugin validate` in Actions: it is the local preflight, and CI cannot tell whether it was run.
The tag ruleset `protect-release-tags` (`refs/tags/v*`) forbids deletion and non-fast-forward updates only, so creating a new tag
needs no bypass; the default token permission is read, hence the explicit `contents: write` in `publish`.

## Rejected

- `@changesets/cli` as a dev dependency — violates guardrail 1 for the sake of a single package;
  the functionality at our scale is 60 lines of Node.
- A manual CHANGELOG in the release commit "from memory" — loses the link to tickets.

## Consequences

- A [devex] ticket for `.changeset/README.md`, `tools/release.mjs`, `tests/release.test.mjs`,
  an empty `CHANGELOG.md`; the command is in CLAUDE.md. The ticket and brief templates remind
  about the changeset.
