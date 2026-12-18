# 0001 — MVP shape of the Sentry plugin

Date: 2026-12-16. Decided by: the owner (a picker in the coordinator's session) based on a check of the
Orca plugin API, the v2 manifest schema, the Git Control code and docs.sentry.io
([../pitfalls.md](../pitfalls.md)).

## Context

An Orca plugin for Sentry "in the spirit of Git Control" is needed: view issues and details, press
buttons as in Sentry, multiple connections. The open questions were: what "trigger"
means, which Sentry, the UI shape, where to keep tokens.

## Decisions

1. **"Trigger" = issue actions** via buttons as in Sentry: Resolve (now / in
   next release), Archive (until escalating / forever / for a period), Unresolve, Assign
   (me / member / team), Bookmark, Open in Sentry. Sending test events
   via DSN and launching an AI agent on an issue are **not MVP** (stage 3 candidates).
2. **Sentry — self-hosted ≥ 24.x** as the main case (the owner has self-hosted, org
   `sentry`); sentry.io and regions are supported by entering the host URL. Only org-scoped
   API paths; fallback to the old ones is a separate decision.
3. **UI — HTML (`ui: html`), not `components`**: a sidebar panel (list, quick
   actions) + a full-screen tab (custom editor for `.sentry`) for stack traces and
   details. The tab opens via the **marker file `Sentry.sentry` at the workspace root**,
   added to `.git/info/exclude` (the Git Control technique). The owner agrees to this
   technique. Sources `panel/index.html`, `panel/tab.html`, `style.css`, `app.js`;
   the build inlines CSS/JS into `sidebar.html`/`tab-built.html` for the web client.
4. **Tokens — in `orca.secrets`** (`secrets:own`, OS keyring), under the key
   `token:<connectionId>`; the connection list (`name`, `url`, `org`) is in
   `orca.storage`. Not via `git credential`, not via `security`.
5. **Notifications about new issues** — in the MVP: the worker lives permanently thanks to
   `statusBarItems`, polls `issues/?query=is:unresolved&sort=new` about every 3 minutes
   for the active connection, sends `notifications.show` (up to 5 per cycle), setting
   `notifyNewIssues` (all / off) in `contributes.settings`. The model is the MR/PR polling in
   Git Control.
6. **No dependencies**: plain JS, Node built-in modules, `fetch`; the Git Control reference
   is also dependency-free.

## Stages

- **MVP**: connections (list, check, switcher), issue list (title,
  culprit, shortId, count/users, sparkline, lastSeen, assignee; search, filters
  project/environment/period/sort, cursor pagination), issue card (stack trace
  with in-app expanded frames and context lines, tags, breadcrumbs, prev/next
  event), the actions from item 1, the notifications from item 5, the "Sentry" status bar.
- **Stage 2**: workspace → Sentry project binding; a click on a frame opens the file
  (`editor.open`); bulk actions; comments (`notes`); a counter in the status bar;
  notifications about regressed.
- **Stage 3**: Fix with AI (`llmFormat` → `agent.launch` with a prompt), releases, merge,
  a test event via DSN, crons.

## Consequences

- MVP capabilities: `workspace:read`, `workspace:write` (editor.open), `notifications:
  show`, `storage:own`, `secrets:own`, `settings:own`. `agent:launch` — only with
  stage 3.
- `engines.orca >= 1.4.248` (statusBarItems, workspace:write).
- The Sentry event is trimmed in the worker + the response is split into parts (1 MiB limit).
