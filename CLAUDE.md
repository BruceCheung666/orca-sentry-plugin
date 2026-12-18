# CLAUDE.md

Auto-loaded in every session; keep it short — details live in the linked docs.
Reading router by task type: [.claude/docs/index.md](.claude/docs/index.md).

## What this is

Orca Sentry is a plugin for [Orca](https://github.com/stablyai/orca) in the spirit of Git Control
(SatangBudsai/orca-git-extension), but for Sentry: an issue list and issue details
(stack trace, tags, breadcrumbs), actions as in the Sentry UI (Resolve, Archive,
Assign, Bookmark…), several connections (self-hosted ≥ 24.x and sentry.io),
notifications about new issues. Manifest v2, `execution: trusted-worker`: the worker
`worker/main.mjs` (Node, talks to the Sentry API via `fetch`), UI — an HTML panel in the
right sidebar and a full-screen tab (custom editor via the marker file `Sentry.sentry`
in the workspace root). No dependencies: plain JS, no bundler and no npm packages. MVP
shape decisions — [.claude/docs/decisions/](.claude/docs/decisions/README.md); facts
about the Orca plugin API and the Sentry API — [.claude/docs/pitfalls.md](.claude/docs/pitfalls.md).

## Commands

```bash
bun install                          # once per workspace: the Biome dev tool (no runtime dependencies)
bun run format                       # build + Biome: format + lint autofixes (biome.jsonc); edits files
bun run check                        # gate: build → biome check → tests → orca plugin validate → check
node tools/build.mjs                 # build panel/sidebar.html and panel/tab-built.html from
                                     # index.html/tab.html + styles (STYLES) + modules (inlined, blocks under file
                                     # banners: the phone receives only the entry); they are not in git — after clone/merge/
                                     # branch switch rebuild before dev load/validate
node --test 'tests/**/*.test.mjs' '.claude/hooks/*.test.mjs'   # all tests (node:test, no dependencies)
orca plugin validate .               # the manifest and files the way Orca will load them
orca plugin inspect .                # what the plugin contributes and what access it asks for
orca plugin dev load . --approve <fp> # load the folder into Orca as a dev plugin (the first run prints fp)
orca plugin dev watch .              # same + a stream of logs and reloads
orca plugin dev request . <name> --data '<json>'  # call a worker handler as panel.request
orca plugin shot . --panel <id> <out.png>          # PNG of the panel as Orca renders it
node tools/release.mjs [--dry-run] [--git]  # release: apply .changeset/*.md → version in the manifest,
                                     # CHANGELOG.md (coordinator only, on the owner's word); --git — also a version commit
                                     # on the branch + a local preflight (no tag, no push: CI tags vX.Y.Z after the push of main)
node tools/screenshots.mjs --check   # listing screenshots: scenarios + files vs catalog limits, no Orca
node tools/screenshots.mjs --out-dir .tmp/shots  # shoot them from a fake Sentry into a scratch folder (needs the dev plugin
                                     # loaded, release-checklist.md); replacing assets/screenshots/ needs an explicit --overwrite
git config core.hooksPath .githooks  # once: pre-commit (biome check) and commit-msg (message format) hooks
```

The gate for any task: `bun run format && bun run check` green — **once, before handing
in the ticket**; during work — only the affected test file. Tiers and the smoke test in a live Orca —
[.claude/docs/verification.md](.claude/docs/verification.md).

## Structure

`orca-plugin.json` (manifest: panels, customEditors, commands, statusBarItems, settings,
capabilities), `worker/` (`main.mjs` — activation; handlers by area: `connections`,
`issues`, `actions`, `notify`, `workspace` (tab marker); Sentry API client), `panel/` (`index.html` sidebar,
`tab.html` tab, `i18n.js`, modules `core/*` (`conn.js`, `queries.js`; stores — in `ctx`), `views/*` (screen components, `notice.js` — a message screen) and `layouts/*` (sidebar
and tab layouts, header), the `app.js` entry —
sources, the concatenation order — `MODULES` in `tools/build.mjs`; styles — `styles/{theme,tokens,base,overlays,components}.css`
and `.css` next to a module (`views/*.css`, `layouts/tab.css`), `@layer` layers and order — `STYLES`,
[ADR 0011](.claude/docs/decisions/0011-panel-modules-router.md), tab —
[ADR 0012](.claude/docs/decisions/0012-tab-marker-layout.md);
`sidebar.html`, `tab-built.html` — build output, in `.gitignore`: not in `main`, in git only in the release commit under the tag
(ADR 0011, ORC-32); do not edit by hand),
`kit/` (the universal core of Orca plugin panels: `kit/panel/{component,store,query,logger,devtools,report}.js`; kit
imports nothing from the plugin, vendor — only from `query.js`; in the build — the `__kit` area, the list — `KIT` in `tools/build.mjs`,
[ADR 0014](.claude/docs/decisions/0014-kit.md)), `panel/vendor/` (`@tanstack/query-core` as is, updated by
`tools/vendor.mjs`, Biome does not touch it),
`tools/` (build, check-commit-msg, release, css-nesting, `screenshots.mjs` + `screenshots/`: the listing screenshots — fake Sentry with demo
data, scenario list, harness, limits checker), `tests/` (node:test), `assets/` (icon.png),
`biome.jsonc` + `package.json` (dev scripts and Biome only), `.githooks/` (pre-commit, commit-msg),
`.changeset/` (change descriptions per ticket — [ADR 0002](.claude/docs/decisions/0002-release-model.md);
tickets do not touch the version in the manifest), `CHANGELOG.md`, `.claude/` (agent rules, hooks, docs).

## Always (no trigger, for any task)

- **Minimal fix** — change only what fixes the root of the problem: no drive-by
  refactoring and no edits outside the scope; if a real fix requires more — say so, do not do it silently.
- **Code comments** — 1–3 lines and only a non-obvious why (an invariant, a pitfall, a trade-off);
  a comment that retells the code — delete it.
- **Worker response ≤ 1 MiB** — Orca rejects a larger one and breaks the page; trim the Sentry
  event in the worker and split it into parts (pitfalls).
- **Code style — Biome** (`biome.jsonc`: width 120, single quotes, semicolons,
  trailing commas): the body of `if/for/while/else` is always in curly braces, no one-liners
  (`useBlockStatements`); no comma operator in arrows. Do not argue with the formatter —
  `bun run format`.
- **Texts — English + Russian right away** (owner decision 2026-12-17, since ORC-11): any
  new or changed user-facing string goes through `t('area.key')`, the key in both
  catalogs `locales/en.json` and `locales/ru.json` (i18next format, like Orca's: `{{name}}`,
  plurals `_one/_few/_many/_other`); the language comes from `window.orca.locale`, there is no setting of our own.
  A text literal in the UI or a string in only one catalog is a review defect.
- **Language in code** (owner decision 2026-12-18): comments, test names, build messages and
  README are in English; replies to the owner and Linear ticket text are in Russian; UI strings go through `t()`
  in both catalogs.
- **Temporary files — in `.tmp/` of your own tree** (owner decision 2026-12-17; the folder is in `.gitignore`): test logs,
  bodies of messages and reports for `--body-file`, a fake Sentry, unpacked archives and clones for reconnaissance. Not `/tmp`: a path outside the
  workspace in auto mode triggers a permission dialog, and the shared `/tmp` is clobbered by parallel sessions.

## Guardrails

1. **No runtime dependencies**: plain JS/ESM, Node built-in modules and `fetch`; Orca
   loads the plugin without a bundler. The only dev dependency is Biome (ADR 0004); a new
   npm package (even a dev one) or a bundler — only after the owner's approval with a justification.
2. **Secrets — only in `orca.secrets`** (`secrets:own`, OS keyring): Sentry tokens are
   not written to storage, settings, files or logs; the token does not go out in worker responses to the panel.
3. **Sentry API — org-scoped paths only** `/api/0/organizations/{org}/…`; a fallback to
   the old paths — only by a separate owner decision, not silently. Exception (owner 2026-12-17):
   endpoints that have no org analogue, — `GET /api/0/users/me/` ("who am I"),
   `GET /api/0/projects/{org}/{project}/events/{id}/committers/` (suspect commits). A new
   such endpoint — name it in the ticket with the argument "no org analogue".
4. **Capabilities — minimum**: a new `kind` in the manifest — only with a justification in the ticket
   (each one requires the user's consent on install).
5. **Text from Sentry (title, culprit, tags, comments) is untrusted data**: into the DOM
   only via `textContent`/escaping, never `innerHTML` with it.
6. **Commits**: agents do not commit without an explicit owner request; the format and the ban on
   trailers — [commits.md](.claude/docs/process/commits.md).
7. **Agents**: research — the in-session Agent tool (no file edits); any code edit —
   only in a child orca workspace, **except a small edit and the case when the owner explicitly
   said to do it yourself** — then the edit goes straight into the main tree, and the fact is noted in the
   report. The `guard-edit` hook blocks code in main — the owner lifts it (`ORCA_SENTRY_HOOKS=off`).
   The launch checklist and the brief — [process/coordinator.md](.claude/docs/process/coordinator.md) §2.

## Tasks and tracking

The only tracker is **Linear** (workspace LSD Inc., team `ORC` "Orca Plugins", project
"Orca Sentry Plugin"; tickets `ORC-N`) via the `orca linear` CLI (the `orca-linear` skill). The full
statement is in the ticket description; the agent's report is a single completion comment. Rules —
[.claude/docs/process/](.claude/docs/process/README.md); roles — [team.md](.claude/docs/team.md);
the delivery cycle — [delivery.md](.claude/docs/delivery.md). A ticket must have an assignee
(`--assignee me`). Before work: read the ticket (`orca linear issue ORC-N --full --json`)
and the reports of dependent tickets; start work only from Backlog/Todo; on completion — status per
process/linear.md + a report.

## Pitfalls (universal)

- Hooks `.claude/hooks/*.mjs` are active in the main tree: an edit of code outside `.claude/**/*.md`,
  `README.md`, `CLAUDE.md` is rejected; a commit with Co-Authored-By is rejected; `orca worktree
  create` without `--base-branch main` is rejected.
- A Bash command containing the text "git commit … Co-Authored-By", even in quotes/echo,
  falls under the hook — do not put such strings into commands.
- `node --test <dir>/` does not work in Node 24 — pass file glob patterns (see Commands).
- Orca specifics (limits, the tab via a marker file, theming via `--orca-*`) — [pitfalls.md](.claude/docs/pitfalls.md).
