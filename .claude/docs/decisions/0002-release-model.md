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
   files. `--dry-run` prints the result without writing. With `--git` (ORC-32) the script itself makes the commit
   `release: vX.Y.Z` and a release commit with the panel build under the tag `vX.Y.Z`
   (ADR 0011, ORC-21 addendum); push — the coordinator, on the owner's word (coordinator.md §4). Before the tag the script
   refuses on `orca plugin validate --json` errors or warnings; the order of steps and the listing check —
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
`check.yml` (push to `main`, PR) — three parallel jobs: `lint`, `test`, `build`; `release.yml` (tag `v*`) runs `bun run check:ci`
(aggregate build → biome → tests), after which the `release` job (`contents: write`) creates a GitHub release: the notes are the
`## X.Y.Z` section from `CHANGELOG.md`, no assets. There is no `orca plugin validate` in Actions, it is local.

## Rejected

- `@changesets/cli` as a dev dependency — violates guardrail 1 for the sake of a single package;
  the functionality at our scale is 60 lines of Node.
- A manual CHANGELOG in the release commit "from memory" — loses the link to tickets.

## Consequences

- A [devex] ticket for `.changeset/README.md`, `tools/release.mjs`, `tests/release.test.mjs`,
  an empty `CHANGELOG.md`; the command is in CLAUDE.md. The ticket and brief templates remind
  about the changeset.
