# Verification — checks and gates

Tiers: during work — targeted; before handing in — the full gate once; at acceptance —
the gate in the main tree after the ff-merge; smoke in a live Orca — when the UI,
manifest or the panel ↔ worker contract changed.

## Tier 1 — during work (worker)

- The affected test file: `node --test tests/<file>.test.mjs > .tmp/test.log
  2>&1; tail -n 15 .tmp/test.log` (the workspace's `.tmp/` is in `.gitignore`).
- Panel pages are not in git (ORC-32): in a workspace, after `bun install` and after editing `panel/*` — `node tools/build.mjs`
  before `dev load`/`validate`/`shot` (`bun run check` and `format` build on their own).
- A worker handler without UI — `orca plugin dev request . <name> --data '<json>'` (needs a
  loaded dev plugin; one dev folder per key — [process/workspaces.md](process/workspaces.md)).

## Tier 2 — the full gate (before handing in and at acceptance)

```bash
bun run format          # build + Biome: format + lint autofixes (biome.jsonc); edits files
bun run check           # = build → biome check → tests → orca plugin validate → orca plugin check
orca plugin inspect .   # by eye: capabilities did not grow without a decision in the ticket
```

In GitHub Actions (`check.yml`) there are three separate jobs: `lint` (biome), `test`, `build` (page build + the `panel-pages` artifact);
`bun run check:ci` (build → biome → tests) remains the aggregate for `release.yml`. There is no Orca CLI in Actions, `orca plugin validate`/`check` run locally only.
`bun run check` is the single gate command (ADR 0004); the first run in a workspace — `bun install`
(installs only `@biomejs/biome`, the plugin has no runtime dependencies). The pre-commit hook
`.githooks/pre-commit` repeats `biome check` — a commit with unformatted code will not pass.

A green gate in a workspace ≠ green in main: acceptance repeats the gate in the main tree
after the ff-merge ([process/coordinator.md](process/coordinator.md) §3.2).

## Tier 3 — smoke in a live Orca

When the ticket changed the manifest, the panel, the tab or the request contract:

1. `node tools/build.mjs`, then `orca plugin dev load <folder> --approve <fp>` (the first run prints fp; new
   capabilities require a new approval — the owner gives it).
2. `orca plugin open <key> --panel sentry` — the panel opened, the theme (light/dark)
   applied, no errors in `orca plugin logs <key>`.
3. The ticket scenario by hand or `orca plugin shot` for a visual check.
4. `orca plugin dev inspect` — the panel's DevTools when something looks odd.

A temporary project for the tab (a folder with the `Sentry.sentry` marker, a fake Sentry, snapshots): the folder — in `.tmp/` of your own
workspace, not in `/tmp`; `orca repo add` on it — only if the tab cannot be opened without it. After smoke — `orca project setup-delete
--setup <repo id> --force` (the id — from `orca repo list`) and delete the folder; `repo hide` is not enough — hidden projects
are still visible in the owner's lists (that is how 6 entries remained after ORC-15…20, 2026-12-17).

What the gate **does not prove**: behavior on a real Sentry (needs a connection with a
token — the worker does not have it, the coordinator/owner checks on their own), the 1 MiB
limit on real events with stack traces (check on the "fattest" issue of the
connection), the Orca web client on a phone (inlining the build is the only protection).

## Red run

Before diagnosing, check: someone else's parallel run (`ps aux | grep "node
--test"`), a stale workspace base (`git log -1` versus main), an unbuilt or
stale panel build (`node tools/build.mjs`). Start fixing a test only when the noise is ruled out; a file in scope must
pass both solo and in the full run.
