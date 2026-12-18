# Pitfalls: the Orca plugin API and the Sentry API

Facts verified against primary sources on 2026-12-16 (Orca 1.4.311, host API 1.10; types
`/Applications/Orca.app/Contents/Resources/plugins/types/*.d.ts`; the manifest v2 schema
`docs/schemas/plugins/orca-plugin.v2.schema.json` in the stablyai/orca repo; Git Control
v0.17.1 code; docs.sentry.io). A new pitfall is a separate line in its own
section with a date; do not rewrite other people's lines.

## Orca: worker and panels

- **A `panels.handle` handler response ≤ 1 MiB UTF-8** — Orca rejects a larger one, and
  the panel page breaks. Git Control keeps `MAX_ANSWER = 960 KiB` and splits anything larger
  into parts: the response `{ __parts: { id, count }, part }` + the handler `answer.part`, and the panel
  stitches them together. A Sentry event with a stack trace, vars and breadcrumbs can exceed it —
  trim it in the worker (keep exception/stacktrace/breadcrumbs/request/message,
  frames without `vars`) and keep the splitting as insurance.
- **The response must be plain JSON only**: `undefined`/`NaN` in a field → Orca rejects the whole response
  ("answered with a non-JSON value"). Run it through `JSON.parse(JSON.stringify(x))`.
- **`panels.post` ≤ 256 KiB and ≤ 200 messages / 10 s** — events to the panel, not data.
- An error with a `code` from the host error codes (`invalid_params`, `conflict`, `too_large`…)
  reaches the panel with that code; any other becomes `action_failed`.
- A worker with `statusBarItems` in the manifest **starts when the plugin is enabled and lives
  permanently** — this is how background polling is done (notifications about new issues). Without them
  the worker starts on the first request and may be stopped.
- `secrets:own` → `secrets.get/set/delete` on top of the OS keyring; `secrets.protection`
  answers `os-keyring | unavailable` (on unavailable `set` fails — show it to the
  user, do not fail silently). Tokens go here only.
- `storage:own` — a JSON store shared by the worker and panels; `onDidChange` hears each other's
  writes.
- `orca.host.has(method)` — check before methods newer than the minimum
  `engines.orca`.
- Processes from the worker (`node:child_process`) are available — but not needed for Sentry;
  the `orca` CLI binary — `/Applications/Orca.app/Contents/Resources/bin/orca`.
- (2026-12-16, research/git-control-worker) Orca waits up to 2 s for `export function deactivate()`;
  the reference does not have it and does not clean up timers — for us `deactivate` is mandatory
  (`clearInterval` of the pollers). Re-send `statusBar.update` about every 60 s even without
  changes: Orca may lose items on a window reload. Tooltip ≤ 256 characters.
  On a `/consent|not enabled/i` error from a host method — retry in ~10 s (Orca
  restarts the plugin).
- (2026-12-16) The "new vs known" pattern for notifications: the first cycle only
  fills the known ids without notifications; records not visible in the response are kept for ~24 h
  (a temporary API failure does not make everything "new"); read the setting every cycle.
- (2026-12-16, research/orca-plugin-testing) The `orca/testing` test kit (`mockHost`,
  `mountWorker`) **does not check** the 1 MiB response limit and plain JSON — the invariants
  `JSON.parse(JSON.stringify(x))` and `Buffer.byteLength(...) <= 960*1024` are checked by
  the tests themselves. Tests that import `orca/testing` run only via `orca plugin
  test .` (or `node --import …/orca-test-register.mjs`); the rest — with a bare `node --test`.
- (2026-12-16) `orca plugin check .` does not check an HTML panel (`ui: html`) at all; for
  `customEditors[].entry` (our tab) it does a static `<script>` check (syntax,
  imports, size, `eval`). `orca plugin shot --act` is rejected for html panels —
  an automated test of HTML without a DOM is impossible, so move the panel logic into DOM-independent modules.
- (2026-12-17, ORC-8) While polling, the worker needs a language for the notification text, and `window.orca.locale` exists only in the frame:
  the panel passes it with the `notify.locale` handler (ADR 0009), and the worker renders via `panel/i18n.js` + `locales/*.json`. A panel with
  `whenHidden: keep` does not reload the list on a worker event — otherwise the "N new" reset would happen while the user is not looking.

## Orca: UI, tab, theme

- **A full-screen tab cannot be opened "out of thin air"**: a custom editor opens
  only through a file. The Git Control trick is a marker file in the workspace root (`Git.control`),
  added to `.git/info/exclude`, then `editor.open({ workspaceId, path })` or
  `orca file open <file> --worktree path:<top> --focus --json`. For us —
  `Sentry.sentry` (the extension in lowercase: the phone client matches case-sensitively).
- `workspace.readContext().workspaceId` may not match the id from `workspace.list` —
  Git Control matches by terminals, then by id, then by name+branch (only
  unambiguously). Fail with a clear message if the workspace is not found.
- **The Orca web client (phone) loads the frame as a single sandboxed document** without access to
  neighboring files — styles (`STYLES`) and modules (`MODULES`) are inlined into the HTML by the build
  (`tools/build.mjs`); escape `</style` and `</script` inside.
- (2026-12-17, ORC-21, Orca 1.4.312) More precisely: desktop by default is an isolated frame `orca-plugin-frame://` that serves
  the whole plugin folder (`<script src>`/`import`/`<link>` work); the phone (RPC `plugins.readPanelEntry`), the browser
  fallback and desktop with `ORCA_PLUGIN_ISOLATED_FRAMES=0` (the `experimentalPluginIsolatedFrames` setting) — only the text of the
  entry in `srcdoc` with CSP `default-src 'none'; script-src 'unsafe-inline'`. Looking at the desktop frame is not proof
  for the phone; the phone path on desktop is reproduced by `ORCA_PLUGIN_ISOLATED_FRAMES=0` (ADR 0011, ORC-21 addendum).
- The theme arrives as CSS variables `--orca-background`, `--orca-foreground`,
  `--orca-destructive` (not as a class); detect the light theme by the background's brightness and
  watch with a `MutationObserver` on `<html>` (style/data-theme). Everything else is
  `color-mix` of these two. (ORC-16) The whole palette is `panel/styles/theme.css` (the `theme` layer, `--orca-*` only there;
  light is `html.light`), the light-theme detection and all subscriptions to its change are `initTheme()` in `panel/core/theme.js`.
  The host's unlayered styles beat any of our `@layer`s: the frame template inserts without a layer
  `:where(html.light){color-scheme:light}`/`:where(html.dark){…}` (and `--orca-*`), so the `color-scheme` from `theme.css`
  is actually set by the host's class on `<html>` (ADR 0011 §4).
- Panel: `ui: "html"` by default; `whenHidden: "keep"` preserves the page between
  hides (do not rely on `visibilitychange`). `components` panels do not suit
  us — we need our own stack trace markup.
- In the panel: `window.orca.plugin.request(name, input, { timeoutMs })`; the fallback is
  `window.orca.host.call('plugin.request', …)`. In the tab `window.orca.document.get()`
  is available (the content of the marker file).
- (2026-12-17, ORC-3) The panel listens to worker events (`panels.post`) via
  `window.orca.plugin.on(name, fn)` — not `window.orca.on` (that has frame events like `theme`).
- (2026-12-17, ORC-11) The Orca language is `window.orca.locale` (BCP-47, `readonly`, `orca-frame.d.ts`); there is no change event
  (only `theme`) — read it on frame load, a language change is visible after the panel reloads. The worker has no locale at all;
  manifest v2 has no localization of plugin strings (`description`/`title`/settings — one language, English for us).
  Of a thrown worker error, only the host `code` and `message` reliably reach the panel: Orca replaces a custom `code`
  with `action_failed`, extra fields are not guaranteed — a stable error code is carried by the `[code] ` prefix in `message`
  (ADR 0007).
- `shell.openExternal` — only on a click/press in the frame, desktop; for a foreign
  host Orca asks the user (`opened: false` on refusal).
- (2026-12-17, ORC-6) For Orca workspaces (git worktrees) `.git` is a **file** `gitdir: …/.git/worktrees/<name>`: the exclude
  lives in the common directory (`gitdir` → `commondir` → `info/exclude`), not in `<root>/.git/info/`. Deleting the file does not
  close an open tab; after `dev reload` the tab is restored from the file. Orca forwards Cmd/Ctrl-`keydown` in the tab frame
  to the host (`editor.keydown`) without `preventDefault`. The `workspaceId` from `readContext` (worker and frame) and the id from
  `workspace.list` are of the same form `identity:wt2:local:<uuid>` (ADR 0012).
- (2026-12-17, ORC-6) Tab smoke: `dev request . tab.open` resolves the workspace by **Orca's current focus** — before
  **each** call, `orca worktree activate --worktree path:<your own>` and check `orca worktree show --worktree active`,
  not once before a series (focus is switched by the owner and other agents — the marker would go to someone else's workspace). When
  the plugin's dev folder = the workspace, writing the marker triggers a dev reload and the tab frame is remounted, and `shot --editor`
  mounts a new frame for every snapshot — a live event (`tab.show`) cannot be checked this way; the live tab is visible in
  `shot --window`.
- (2026-12-17, ORC-14) The host's `editor.open` does not accept a string — a position only via the CLI `orca file open <abs. path>
  --worktree path:<root> --line N --column M --focus --json` (works from the worker via `execFile`, the response is
  `{ ok, result: { relativePath, opened } }`). Orca puts the CLI path for its processes in `ORCA_CLI_COMMAND` /
  `ORCA_CLI_BIN_DIR` (macOS: `…/Orca.app/Contents/Resources/bin/orca`). `dev request . frame.open` resolves the workspace
  by Orca's focus, like `tab.open` (ADR 0013).
- Panel/status bar icons are a fixed enum (`bug`, `bell`, `layers`…) or
  an inline SVG path (`engines.orca >= 1.4.274`).

## Orca: manifest and installation

- Format 2 requires `engines.orca >= 1.4.245`; `statusBarItems`, `workspace:write`,
  `agent:launch`, `terminal:read` — `>= 1.4.248`; raise to the "Since" of the newest
  field. Do not write `publisher`: Orca derives it from the repository owner (`local` for
  a folder).
- `id` is kebab-case; the install key is `<publisher>.<id>`. The keys `stablyai.*`,
  `orca-*` are reserved.
- `contributes.events` — at most 5; `hooks` — 8.
- (2026-12-16, ORC-2) A panel's `whenHidden: keep` requires `engines.orca >= 1.4.291` —
  `orca plugin validate` rejects less; ours is `>=1.4.291`.
- (2026-12-16) `orca plugin shot … --theme light` for html panels **does not change** the frame's
  theme (the snapshot stays dark, in the Git Control reference too) — check the light theme in a
  live Orca with the app theme switched.
- (2026-12-18, ORC-56) The light theme, clicks and side-by-side compositions for the listing are done not by `plugin shot` but by a page of ours
  in Orca's embedded browser (`orca tab create --focus` → `viewport --width --height --scale 1` → `wait --fn` → `screenshot` → `tab close`):
  `tools/screenshots/harness.mjs`. `connections.save` always makes a random id (an unknown `id` is "not found"): read it from the
  answer and pass `connectionId` explicitly; `save` makes the first connection active, so restore `activeId` afterwards.
  The embedded browser has its own page zoom (0.9 here): `orca viewport W H` sets device pixels, the page then has
  `devicePixelRatio` 0.9 and `innerWidth` W/0.9, and the screenshot is the whole pane (larger than the viewport) — the harness
  zooms the scene by 1/dpr and crops the top-left corner (`tools/screenshots/png.mjs`). `viewport` emulation outlives the tab: `--reset`.
  `plugin shot --theme` needs the window hidden/minimized, a browser tab needs it visible — do not mix them in one run.
- (2026-12-16) `orca plugin shot` accepts only the plugin key (`local.sentry`),
  not a path; a dev plugin is loaded from a single folder — before deleting the workspace it
  was loaded from, `orca plugin dev unload local.sentry`.
- (2026-12-18, ORC-34) Changing the `id` (`orca-sentry` → `sentry`) changes the plugin key `local.orca-sentry` → `local.sentry`
  and resets the dev storage and secrets: connections and tokens are added anew (<owner-conn> — by the owner, manually).
- The dev cycle: `orca plugin dev load <dir> --approve <fp>`; a change in capabilities
  requires a new fingerprint; `dev watch` streams logs and reloads; `dev request`
  calls a handler without a panel.
- (2026-12-17, ORC-3) The dev-load fingerprint is tied to `contentIdentity: dev:<folder
  path>` — every new workspace gives a new fp with the manifest and access unchanged.
  Code edits inside the same folder do not require a new approval; before
  approving, the coordinator checks the access list in `orca plugin dev load <dir> --json` (without `--approve`).
- (2026-12-17, ORC-4) A dev load from a workspace works on the **same storage/secrets of the `local.sentry` key**
  as the owner's plugin: `connections.list` shows their real connections, and
  `dev request … issues.list|projects.list` without `connectionId` goes to their active Sentry. In smoke pass
  `connectionId` explicitly; if the active one was changed for a snapshot, restore the previous `activeId` before `connections.delete`.
- (2026-12-17, ORC-4) `orca plugin shot` of an html panel with `whenHidden: keep` captures the already open page: a repeated
  `dev load` without edits does not reload it, `visibilitychange` does not arrive during capture — trigger the refresh for a snapshot
  with a worker event (for example, `connections.setActive` → `connections.changed`).
- (2026-12-17) **`orca plugin install <folder>` / the "Local folder" UI copies and hashes all files
  except the root `.git/`** — `node_modules/` is included, and the symlink `node_modules/.bin/biome` from
  `bun install` gives "unsafe file path or symlink" (same for `plugin inspect`). There is no ignore mechanism
  and no file list in the manifest. `dev load` skips `node_modules/`, `.orca/`, `.git/`.
  Install from a folder only from a snapshot `git archive <tag> | tar -x -C <dir>`; the regular way is by Git URL from a tag.
- (2026-12-17, ORC-32) **The panel build (`panel/sidebar.html`, `panel/tab-built.html`) is not in `main`** — it is in
  `.gitignore`. Orca's install (Git URL, directory) takes the commit's files without a build step, so
  `orca plugin install owner/repo` from `main` fails (no entry), and from the tag `vX.Y.Z` works: the release commit
  is made by `node tools/release.mjs --git` ([ADR 0011](decisions/0011-panel-modules-router.md), ORC-21 addendum).
  A workspace branch and a fresh clone without `node tools/build.mjs` have no panel: `orca plugin validate`/`dev load`
  complain about the missing entry. `git switch` from the release commit to a branch deletes the pages from disk (they were
  tracked) — release.mjs rebuilds them itself.
- (2026-12-17, ORC-8) The dev folder per key is one: while the key is occupied by a workspace folder, `dev load`/`dev reload` of another
  folder with the same key fails with `plugin_invalid … no plugin found`. Returning to main at acceptance — first
  `orca plugin dev unload <workspace folder>`, then `dev load <main>`.

- (2026-12-18, ORC-49; types of Orca 1.4.313 / host API 1.10, manifest schema `x-orca-enum-since`) `workspace.create` is "since host API 1.8" and
  the capability `workspace:create` is since Orca 1.4.259 — the same release as `automation:*`, whose methods are also host API 1.8, so `engines.orca >=1.4.291`
  already covers it (an inference from the two tables; the runtime guard is `orca.host.has('workspace.create')`). Params `{ projectId, hostId?, name?, baseBranch?, agent?, prompt?,
  setup?: 'skip', open? }`, result `{ workspaceId, terminalId? }`; `agent` is a host agent id (`claude`, `codex`…), there is no method listing installed agents, and no permission-mode
  parameter. No side-effect-free probe exists: `orca.grantedCapabilities` (informational, the host re-checks every call) + `host.has` is the cheapest check; a refused call
  rejects with `capability_denied` / `consent_required` / `unknown_method`. The error of an agent failing after the workspace exists only names its id in the message.

- (2026-12-18, ORC-50; types of Orca 1.4.313, git 2.54 checked on temporary repos) "Branch merged" in the worker (`worker/merge-watch.mjs`).
  Host events `workspace.created|removed|changed` exist but arrive only if listed in the manifest's `contributes.events` — we list none (the timer plus the panel's
  `merge.check` are enough), so no event is relied on. Git facts: `git merge-base --is-ancestor A B` is exit 0/1, anything else is an error; an ancestor test alone cannot tell
  "merged" from "never had a commit" (an untouched branch whose base fell behind, or was rebased onto the target, is an ancestor too) — we require the branch reflog
  (`git reflog show --format=%gs refs/heads/<b>`, shared by all worktrees) to hold a `commit`/`cherry-pick`/`revert`/`am` entry; no reflog (a bare common repo, expired entries) = never
  proposed. `git merge-tree --write-tree <target> <branch>` needs git ≥ 2.38, prints the result tree on the first line, exits 1 on conflicts (the tree line is still there) and
  writes tree objects into the repository; equal to `<target>^{tree}` means the branch adds nothing (squash, rebase and cherry-pick merges), checked only when the tip is not an ancestor
  and its own tree differs from the merge base's (a net-zero branch has nothing to merge). `git fetch … -- origin` accepts the `--` terminator. Refs are validated, then turned
  into full object ids before any command that takes revisions (`rev-parse` and `merge-base` do not honour `--` for revisions). Branch `main` of the primary checkout is an
  ancestor of `origin/main` after a pull, so the default branch itself is skipped. The runner starts `git` from the plugin's own folder (never with the repository as cwd:
  on Windows a bare `git` is also looked up in the cwd) as `git -C <worktree> -c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.ext.allow=never -c gc.auto=0 …`, drops
  `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE`/`GIT_CONFIG*` & co. from the inherited env, sets `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, and leaves `GIT_SSH_COMMAND` alone;
  a background fetch (`--no-write-fetch-head`) never runs repository hooks or fsmonitor (a test with real hooks proves it). The identity of a repository is its `origin` remote only.

## Sentry API

- Base: `<host>/api/0/`; auth `Authorization: Bearer <token>`. The sentry.io regions
  (`us.sentry.io`, `de.sentry.io`) are simply another host in the connection.
- List: `GET organizations/{org}/issues/?query=…&project=…&environment=…&statsPeriod
  =…&sort=date|new|freq|user|trends|recommended&limit≤100&cursor=…`; `query` defaults to
  `is:unresolved`, an empty string = everything; `project=-1` = all. Pagination is the
  `Link` header (`rel="next"; results="true|false"; cursor="…"`), not the body.
  Scope `event:read`.
- Details: `GET organizations/{org}/issues/{id}/` (activity, firstRelease, tags,
  stats); comments `…/issues/{id}/notes/`; activity `…/issues/{id}/activities/`.
- Event: `GET organizations/{org}/issues/{id}/events/{latest|oldest|recommended|
  <eventId>}/` → `entries` (exception/stacktrace with `context`, breadcrumbs, request),
  `tags`, `user`, `previousEventID`/`nextEventID` (`collapse=adjacentEvents` turns them
  off); `llmFormat=json|markdown|xml` adds a `formatted` field — the basis
  for "Fix with AI" (stage 3).
- Actions: `PUT organizations/{org}/issues/?id=A&id=B` with the body `status:
  resolved|unresolved|ignored|resolvedInNextRelease`, `statusDetails` (`inNextRelease`,
  `inRelease`, `inCommit`, `ignoreDuration`, `ignoreCount`…), `substatus:
  archived_until_escalating|archived_forever|…`, `assignedTo: user:<id>|team:<id>`,
  `priority`, `isBookmarked`, `hasSeen`, `merge`, `discard`. **Without `id`, status
  updates apply to all issues matching the filter** — always pass `id`. Scope
  `event:write`; up to 1000 ids at a time.
- Reference data: `organizations/{org}/projects/` (scope `org:read`), `…/members/`
  (`member:read`; `user.id` is what `assignedTo` needs), `…/teams/`.
  "Assign to me" — `users/me/` → `user:<id>`.
- Old self-hosted (< 2023) does not know the org-scoped paths `…/issues/{id}/…` — a fallback
  to `/api/0/issues/{id}/` only by a separate decision (guardrail 3). The owner has
  self-hosted ≥ 24.x.
- Limits: when polling for notifications, no more than once a minute per connection.
  (Clarification 2026-12-16, research/sentry-api-mvp:) on 429 Sentry **does not set
  `Retry-After`** — read `X-Sentry-Rate-Limit-Reset` (unix seconds UTC) and
  `-Remaining`; the body `{"detail": "…too frequently. Limit is N requests in W seconds"}`.
- (2026-12-16) **An Organization Auth Token `sntrys_…` does not work for issues** — its
  only scope is `org:ci` → 403. A Personal Token `sntryu_…` is needed (`users/me`, `assigned:me`, `hasSeen/isBookmarked`
  work with it) or an Internal Integration token
  (64 hex without a prefix; the "me" functions are unavailable — `users/me` → 403 "requires a
  user"). Minimum scopes: `event:read`, `event:write`, `org:read`, `member:read`,
  `project:read`. Warn when `sntrys_` is entered.
- (2026-12-16) Connection check: `GET /api/0/` (without an org) → `{ user|null,
  auth.scopes }` — checks the token and scopes; then `GET organizations/{org}/?detailed=0`.
  Org not found → 404; no membership/scope → 403 with no distinguishable text. The self-hosted
  version cannot be learned through the API.
- (2026-12-16) Error body: `detail` is a string **or an object** `{code, message, extra}`
  (`sso-required`, `2fa-required`, `user-required`…) — the parser accepts both.
- (2026-12-16) List: `count` is a string; `stats` arrive by default for `24h`
  (`groupStatsPeriod=""` or `collapse=stats` turns it off — cheaper for notification
  polling); `environment` is an endpoint parameter, not a query token; there is no `is:unhandled` —
  `error.unhandled:true`. Event: `environment` is only a tag; frames are **oldest-first** —
  reverse them for display (except python); `collapse=adjacentEvents` turns off
  prev/next. `substatus`/`priority` may be absent on early 24.x — optional.
- (2026-12-17, ORC-5) A frame's `context` line of minified JS can be very long (the API contract does not
  limit the length; not verified on real events) — `trim-event` trims it too (300 characters), not only `vars`,
  breadcrumbs and `request.data`; what is trimmed is counted in `truncated` (ADR 0008).
- (2026-12-17, ORC-10) `scopes` in storage is a snapshot as of the last "Check" (`checkedAt`):
  for an Internal Integration the scopes are edited in Sentry without changing the token, and the snapshot goes stale silently.
  So `can()` is only for disabling in the UI; a 403 from Sentry on an action must still be handled
  (ADR 0006).
- (2026-12-17, ORC-7) The bulk `PUT …/issues/?id=…` responds **with the applied fields only** (`status`, `statusDetails`,
  the `assignedTo` actor…), not a list of issues — the issue's current state after an action must be re-read with
  `GET …/issues/{id}/` (ADR 0010). `members/` also returns invited people without an account (`user: null`) — they cannot be assigned.
- (2026-12-17, ORC-22) The issue chart — `GET organizations/{org}/events-stats/?query=issue.id:{id}&yAxis=count()&yAxis=count_unique(user)&statsPeriod=…&interval=…&project=-1&dataset=errors` (from the Sentry 24.8 sources): two `yAxis` → the response `{ "count()": { data: [[sec, [{count}]]…] }, "count_unique(user)": {…} }` (with one — `{ data }` without a wrapper); an empty bucket is the value `[]`; Sentry silently replaces an invalid `interval` with its own; without `partial=1` the current unfilled bucket is cut off (a fresh issue shows "no events" with a live total). Without `project` only the user's projects are taken, `-1` — all available. Unique users cannot be summed over buckets — the total for the period is given by `GET …/events/?field=count()&field=count_unique(user)&per_page=1` (`data[0]`). `dataset=errors` only for `issueCategory: error` (and absent), for the others — `issuePlatform`, otherwise the series are empty. `events-timeseries` is a new endpoint, absent on self-hosted 24.x.
- (2026-12-18, ORC-47; getsentry/sentry sources at tags 24.8.0 and 24.12.0, `src/sentry/integrations/api/endpoints/`) Repo ↔ project: `GET organizations/{org}/repos/`
  and `…/code-mappings/` are both `OrganizationIntegrationsLoosePermission` (GET: `org:read|write|admin|integrations|ci`), so `org:read` is enough.
  `repos/` is paginated (`Link`), shows only `status=active` by default, item `{ id, name: "owner/name", url, provider: { id, name }, integrationId, externalSlug, … }`
  (`url` may be null; GitLab `name` is `group/sub/project`). `code-mappings/` item `{ id, projectId, projectSlug, repoId, repoName, integrationId, provider, stackRoot, sourceRoot, defaultBranch }`,
  several rows per project/repo (one per `stackRoot`); **without `project=-1` it returns only the projects the user is a member of**. Both endpoints exist in the 24.8.0 and 24.12.0 sources
  (so on self-hosted ≥ 24) but are not a published API: `publish_status` is `UNKNOWN` for `code-mappings` GET and `PRIVATE` for `repos` GET in both tags, and docs.sentry.io shows only part of the
  response fields — the shape may change without notice. An empty list means no source-code integration, not an error. Not verified on a live self-hosted.

- (2026-12-18, ORC-50; endpoints from the Sentry sources / existing pitfalls, **not verified on a live Sentry**) Resolve-after-merge uses
  `GET organizations/{org}/releases/?project=<project id>&per_page=1` (any row = the project has a release → `statusDetails.inNextRelease`; a 400 on the PUT is retried once without it)
  and `POST organizations/{org}/issues/{id}/notes/` with `{ "text": … }` for the comment (the same `notes/` path as the comment list; the older `…/comments/` alias was not used).
  The client has no retry of its own: `merge-watch.mjs` retries 429 (waits for `X-Sentry-Rate-Limit-Reset`, at most 10 s) and 5xx twice (1 s, 3 s); 400/403/404 are final.

## @tanstack/query-core (panel vendor, ADR 0014)

- (2026-12-17, ORC-23; v5 documentation via context7, to be confirmed on 5.108.8 in ORC-25) The vanilla `QueryClient`
  subscribes to `focusManager`/`onlineManager` only after `client.mount()`. `focusManager` by default listens
  **only to `visibilitychange`** — with `whenHidden: keep` it may not arrive; your own listener — `setEventListener`, where
  a callback without an argument re-evaluates focus and wakes the observers, and `false` pauses retries (a frame blur in
  Orca is not a reason). The default `networkMode` `'online'` looks at the frame's `navigator.onLine` — for requests to the worker
  over IPC that is a false signal, `'always'` is needed. In Node `isServer === true`: the default `gcTime` is `Infinity`.
- (2026-12-17, ORC-25; confirmed on 5.108.8) `client.mount()` is mandatory; `isServer === true` in Node, so
  the default `gcTime` is `Infinity` and there are no garbage-collection timers. Wrapper pitfalls (`kit/panel/query.js`): the
  `QueryObserver` listeners are called **synchronously**, including from inside `subscribe` — kit wraps them in
  `notifyManager.batchCalls`; `undefined` in observer options overrides the client defaults (`staleTime: undefined` →
  0) — empty fields are dropped; `refetch`/`fetchNextPage` with `cancelRefetch: true` by default cancel the running request —
  kit passes `false` (a double click does not spawn requests); a `MutationObserver` keeps a mutation with its `variables` in the
  `MutationCache` while it is attached to it, and `gcTime: 0` does not change that (and together with `reset` it loops `scheduleGc` of
  a running mutation) — for `secret: true` kit removes the entry from the cache on `success`/`error`, while `variables` live in memory of the
  observer until `reset`/the next `mutate`/the component's `destroy` (they do not reach storage, files or logs); mutation callbacks in 5.108 get the client context as the last argument (kit substitutes
  itself for it). `fetching`/`mutating` deliver the first value asynchronously (the state at delivery time), then — on change.
- (2026-12-17, ORC-24) The vendor build (`bundleVendor`, `tools/build.mjs`) understands only the ESM form from
  `build/modern` 5.108.8: single-line/multi-line `import { a, b as c } from "./x.js";` and `export { a, b as c };`
  (classes — `var X = class`, without `export const`/`export *`); another form in a new version is a build error, not silence.
  Import destructuring is a snapshot: the build allows only `const`/`function`/`class`/`var X = class|function|{` in exports. The package's file graph has no
  cycles, all 23 files are reachable from `index.js`. The panel document with the vendor is ~382 KB (was ~202 KB), a test keeps it ≤ 768 KiB.

- (2026-12-17, ORC-25, smoke on desktop: a temporary event log in the frame + `createQueryKit` with `focus: { window, document }`,
  `refetchOnFocus`, `staleTime: 0`; the edit was removed) **Sidebar, `whenHidden: keep`:** `visibilitychange` (both `hidden` and `visible`),
  `window` `focus` and `blur` **do reach** the frame. Showing the panel (`orca plugin open`, `plugin shot`) gives `visibilitychange` →
  `visible` and about 0.2 s later `focus` (`document.hasFocus()` at the moment of `visible` is still `false`); `blur` comes on its own (~1 s after
  showing) — so kit does not drop focus on `blur`. A collapsed panel gets `hidden`. Kit's requests went out on every `visible`/`focus`
  and did not go out on `hidden`/`blur`: our own `focusManager` listener works in the Orca frame. **Tab:** on showing, the page gets
  `hidden` → `visible` ~0.1 s after load; other transitions were not checked. Not verified without the owner's hands: switching the app
  window, a click into the terminal and back, switching the Orca tab (`orca worktree activate` back and forth did not reliably
  distinguish visibility events from `shot` noise), the web client. Decision: keep `refetchOnFocus` for the list — `staleTime: 15_000` cuts off extra requests.
  **`window.__REDUX_DEVTOOLS_EXTENSION__`:** `undefined` in both the sidebar frame and the tab frame (desktop); `connectDevtools` without the
  extension is a no-op without errors. The web client in Chrome with the extension was not checked. `orca plugin dev request <dir> tab.open` writes the
  marker `Sentry.sentry` to Orca's **current** workspace (after `worktree activate main` — into the main working tree): activate your own before it.

- (2026-12-17, ORC-25) A known build limitation: the `bundleModules` duplicate check does not know the top-level names of `i18n.js`
  (it is outside `MODULES`) — a kit/panel name that coincides with them shows up as a `SyntaxError` in the page, not as a build error.

## Sentry text for agents (ORC-46)

- Anything from Sentry (title, culprit, tags, messages, breadcrumbs) that goes into an agent prompt or MCP tool output passes through
  `worker/agent-text.mjs`: `sanitizeField` (one line, no controls/zero-width/bidi/tag characters, code-point limit with `…`),
  `neutralizeFences` (look-alike replacement of backticks, `<`/`>`, leading `#`, role prefixes), `untrustedBlock` (header + `key: value`
  lines inside BEGIN/END delimiters that data cannot forge: values hold no `<`, `>` or line break). Limits — `LIMITS`; any `max` is capped
  at `MAX_LIMIT`, the whole block at `MAX_BLOCK_CHARS`.
- Build agent text ONLY with `untrustedBlock` (gluing `neutralizeFences` results by hand is unsafe). A custom limit is `field(value, max)`
  (a private class); never pass an object that came from Sentry JSON as a value. For tags use `field(value, LIMITS.tagValue)`.
- Damage limitation, not a defence: the words stay readable, so prefer ids and short sanitised fields in prompts over raw text.
  Not handled: NFKC/homoglyphs, markdown links/images, HTML entities. Variation selectors (FE00-FE0F) are stripped, which also drops emoji styling.

## MCP server for agents (ORC-51 spike, ORC-52)

- (2026-12-18, ORC-51/ORC-52 spikes, live Orca) `contributes.mcpServers[]` = `{ name, command, args, env }` (stdio) or `{ name, url }`. Orca passes `command`/`args`
  unchanged — no placeholders, the cwd is the agent workspace, the plugin folder is not known to the manifest (an installed copy lives in an undocumented
  `<userData>/plugins/<publisher.id>/<contentHash>/`) — so a stdio server needs code in the manifest: **rejected**, the server lives in the worker instead.
- In `mcpServers[].url` a placeholder in the host or port is refused by the validator ("Use an HTTP or HTTPS URL"); `${VAR}` in the **path** is allowed, so the port
  is static (`MCP_PORT = 47651` in `worker/mcp-http.mjs`, a test keeps it equal to the manifest url). Claude Code expands `${VAR}` in the url from the agent's
  environment (verified: `/mcp/${SPIKE_KEY}` reached the server as `/mcp/k123abc`); Codex and others are not verified — promise only Claude Code. Adding
  `mcpServers` and `hooks` adds "mcpServers" and "hooks: agent.launch.before" lines to the approval dialog and no capability kind.
- Hook `agent.launch.before` (`contributes.hooks: [{ "event": "agent.launch.before" }]`, no capability) may add `env` to an agent launch:
  `orca.hooks.on(name, (event, next) => next({ ...event, env: { ...event.env, NAME: value } }))`; the event has `workspaceId`, `terminalId`, `agent`, `command`.
  The hook has 2 s; a throw means Orca goes on. Only launches through Orca (`orca agent launch`, a new agent tab, workspace create…) are hooked; a plain `claude` in a
  terminal and restores of saved sessions are not.
- Orca itself calls the literal url (`/mcp/$%7BSENTRY_MCP_KEY%7D`, a Chrome UA) and `/.well-known/oauth-protected-resource*`: answer fast with 401/404, never crash.
- Our server (`worker/mcp-http.mjs`): `POST /mcp/<key>` only, one JSON answer (no SSE), 127.0.0.1 only; Host must be `127.0.0.1:<port>`/`localhost:<port>`, any Origin → 403;
  GET/DELETE → 405 `Allow: POST`; other paths (incl. `/.well-known/*`) → 404; unknown/expired key → 401; body ≤ 1 MiB (413). Keys (`worker/mcp-keys.mjs`): 32 random
  bytes base64url per launch, only sha256 kept in storage `mcp.keys.v1` with `{ workspaceId, agent, createdAt }`, 14 days, 1000 max (a new launch does NOT revoke older keys; the setting
  turned off or the command "Sentry: revoke agent keys" clears them). The check order is Host → Origin → route shape → the `mcpAgents` setting (cached: change event, else 2 s TTL;
  a request must never cost a host call) → method → key; unauthenticated answers carry `Connection: close`. Setting off → no key issued and 404 for everything. A failed
  `storage.get` of the keys is not cached and never overwrites the stored set (keys issued meanwhile live in memory and are written after a successful read). The port is
  shared by every Orca instance on the machine: a second copy (dev + installed) gets `EADDRINUSE` → a notification (installed) or only a panel line (dev copy), and a retry
  every 30–60 s. Without a registered launch hook the port is not opened at all. A tool call has a 55 s deadline that aborts its Sentry requests (`withAbort` in `sentry-api.mjs`).
- Everything from Sentry in a tool result goes through `untrustedBlock` ([Sentry text for agents](#sentry-text-for-agents-orc-46)); errors are fixed strings by
  `errorCode` (a Sentry `detail` is untrusted and never forwarded). The tool table has no write handler: all calls are GET via `sentry-api.mjs`.

## Process (local pitfalls)

- `node --test <dir>/` does not work in Node 24 — file glob patterns.
- The `guard-bash` hook matches the whole command text: the string "git commit … Co-Authored-By"
  in `echo`/quotes is blocked too.
- (2026-12-17, ORC-13) Panel modules are concatenated into one scope (ADR 0011): a forgotten `import` in a source
  is not visible at build time (the name will be found in a neighboring module), and in an ESM source — a `ReferenceError`. Check:
  `bunx biome lint --only=correctness/noUndeclaredVariables --only=correctness/noUnusedImports panel`; the test
  "modules load in Node" catches access to `window`/`document` at the top level.
- (2026-12-17, ORC-23) `biome.jsonc` includes `panel/**` entirely: the vendor in `panel/vendor/` without the exclusion
  `!panel/vendor` is reformatted and linted by Biome (a diff in foreign code, a failing gate); `kit/` is not in `files.includes` —
  add it together with the exclusion.
