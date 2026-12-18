# Research: the Git Control worker (the reference for `worker/main.mjs`)

Date: 2026-12-16. Source: `/tmp/orca-git-ext-src/repo/worker/main.mjs` (v0.17.1), line
numbers are by this file; types — `/Applications/Orca.app/Contents/Resources/plugins/types/`.
Question: activate/deactivate, the HTTP client, polling and notifications, the status bar,
settings/storage, determining the workspace for the marker file, secrets, logging.

## Short answer

One `export default function activate(orca)` (4854–5379), no `deactivate`. It wraps
`orca.panels.handle` (JSON normalization + chunking), registers handlers, commands, the
`workspace.changed` subscription and three independent polling loops — each with a `busy` flag and
its own `statusBar.update` id. The HTTP client is a bare `fetch` with `AbortSignal.timeout`, errors are
`GitError` (`code='action_failed'`) with extra `status`/`data` fields that reach the panel.
The workspace is determined via `workspace.list` + `workspace.readContext`.

## 1. activate / deactivate

1. `handle = orca.panels.handle.bind(orca.panels)`; `MAX_ANSWER = 960*1024`,
   `MAX_TOTAL = 48 MiB`; `answer.part` is registered.
2. The wrapper: `orca = { ...orca, panels: { ...orca.panels, handle: (name, fn) =>
   handle(name, async raw => …) } }` — inside `r === undefined → null`,
   `JSON.parse(JSON.stringify(r))` (strips undefined/NaN — otherwise Orca rejects the response
   "answered with a non-JSON value"), chunking if > MAX_ANSWER, an error if > MAX_TOTAL.
3. `ORCA = orca` — a module variable for helpers outside activate (storage and the like).
4. A multiplexed handler `'git'` with `ops[op]`; an unknown op →
   `Object.assign(new Error(...), { code: 'invalid_params' })`.
5. `orca.commands.register(id, async () => '<result string>')` — the text is shown by Orca.
6. The first `statusBar.update` immediately on activation.
7. `orca.events?.on?.('workspace.changed', …)` — an optional chain (old Orca without
   worker events); the event is declared in the manifest `contributes.events: [{ on:
   'workspace.changed' }]`.
8. Pollers: `setTimeout(poll, 15_000)` + `setInterval(poll, 3*60_000)`.

There is no `deactivate`, timers are not cleared. By `orca-worker.d.ts:118–122` `activate` is a
default export, an optional `export function deactivate()` is awaited for up to 2 s. **For Sentry
a `deactivate` that clears timers is worth adding.**

Commands and status bar items are declared in the manifest: `commands[]` (id + title),
`statusBarItems[]` (`id, text, icon, tooltip, command`) — `id` matches the `id` in
`statusBar.update`, `command` ties a click to `commands.register(id)`.

## 2. The `forgeApi` HTTP client (1402–1474)

- `fetch(base + path, { method, headers: { ...auth, Accept, 'User-Agent': 'git-control',
  'Content-Type': 'application/json' (with a body) }, body: JSON.stringify(body), signal:
  AbortSignal.timeout(60_000) })`. The outer `NET_TIMEOUT = 110_000` — "panel requests time
  out at 120 s".
- A network error → `GitError(`${host} could not be reached: ${e.cause?.message ||
  e.message}`)`.
- `res.text()` → an attempt at `JSON.parse`, `json = null` on failure.
- 429/403 rate limit: by a regex in `json.message` or `x-ratelimit-remaining === '0'`;
  reset from `x-ratelimit-reset`/`retry-after`; an error with `{ status, resetAt }`.
- 401/403: credential cache reset; detail from `json.message | error_description | error.message
  | error`; `GitError` with `{ data: { kind: 'git-login-denied', status }, status }`.
- Other `!ok` (including 404): detail from `message`, `error.message`, `errors[]`;
  `{ status, json }`. 404 is handled by the callers (`e.status !== 404`).
- Pagination: the Link header is **not** parsed — only `per_page/page`.
  Sentry needs a Link parser (`cursor`, `results="true|false"`).
- Memo: `cached(map, key, ms, fn)` — TTL in ms, caches the promise, deletes on reject,
  a limit of 200 entries FIFO. For the list — a separate cache with stale-while-revalidate and
  `orca.panels.post('reviews.changed', {})` on change.
- `class GitError extends Error { constructor(m) { super(m); this.code = 'action_failed' } }`.
  By `orca-worker.d.ts:43–45` a thrown error with a `code` from the set of host error codes
  reaches the panel with this code; others → `action_failed`. The extra `data` field reaches
  the panel (the panel reads `e?.data?.kind`) — confirmed only from the code, not from d.ts.

## 3. Polling and notifications `pollReviews` (5203–5263)

- Interval `3*60_000` (env override for tests), the first run after 15 s.
- Guard: `if (busy || !orca.host.has('statusBar.update')) return`; `busy` is reset in
  `finally`.
- "New": `knownReviews` (url → timestamp) and `knownStates` — **module variables in
  memory, not storage**, start as `null`. The first cycle only fills them — no notifications.
  `FORGET_AFTER = 24h`: entries not visible in the current response are kept for a day, so that
  a temporary failure does not make everything "new" again.
- The notification setting is read **every cycle**: `settings.get({})` →
  `.settings.notifyPullRequests` ∈ `['off','involved','all']`, a default on error.
- Condition: `known && notify !== 'off' && orca.host.has('notifications.show')`.
- Format: `{ title, body }` — only two fields.
- Limit: `for (const n of out.slice(0, 5)) await orca.host.call('notifications.show',
  n).catch(() => {})` — sequentially, errors are swallowed.
- Cycle errors: `catch (e) { orca.log(`reviews poll: ${e.message}`) }`.
- `.catch` on `statusBar.update`: if `/consent|not enabled/i` → retry after 10 s (Orca
  refuses while it restarts the plugin).
- Manual command: a spinner of Braille characters in the status bar every 120 ms, then
  `panels.post('reviews.changed', {})`.

## 4. statusBar.update

- The item is `{ id, text, tone: 'neutral'|'accent'|'warning', tooltip, visible }`.
- Deduplication: `key = JSON.stringify(item)`; sends only if it changed **or** more than
  60 s have passed (Orca may lose items on a window reload).
- Adaptive interval: 4 s while changing, otherwise ×1.5 up to 15 s; reset on `workspace.changed`.
- Tooltip ≤ 256 characters — the helper `barTip(lines, last)`: lines up to 70 chars, "…and N
  more", the final line "Click to …".

## 5. settings and storage

- settings: always `(await orca.host.call('settings.get', {})).settings.<key>` — the whole
  object, on every access, without a cache and without `onDidChange`; try/catch with a default.
  Write: `settings.set({ key, value })`.
- storage: `host.call('storage.get', { key })` → `.value ?? null`, guard
  `host.has('storage.get')`. The polling state is **not** stored in storage.
- By `orca-services.d.ts:99–103` there is also an object API `orca.settings.get()/set/onDidChange`
  — the reference does not use it.

## 6. The current workspace: `resolveFocused` (4940–4963)

1. `listWorkspaces` — a 10 s cache (an empty response is not cached — Orca is not ready yet); guard
   `host.has('workspace.list')`; items `{ id, path, name, branch, hostId: 'local' |
   'ssh:…' | 'runtime:…' }`.
2. `host.call('workspace.readContext', {})` → `{ terminals[], workspaceId, displayName,
   branch }`.
3. (git-specific) by terminals via the CLI `orca terminal list --json` — not needed for Sentry.
4. `workspaces.find(w => w.id === ctx.workspaceId)?.path`.
5. By `name === displayName && branch`, if there is exactly one match.
6. `lastRepo` — the last one found, commands use `focused || lastRepo`.

**For Sentry steps 1, 2, 4 are enough (+5 optionally).**

The marker file (`openGraphTab` 1199–1208): `P.join(top, TAB_FILE)`, `TAB_FILE = 'Git.control'`
(a lowercase extension — matched case-sensitively), contents `JSON.stringify({…}) +
'\n'`; old names are deleted before writing (macOS case-insensitive FS). Opening:
locally `orca file open <file> --worktree path:<top> [--focus] --json` via the CLI (parsing
`res.ok`); on a remote host `host.call('editor.open', { workspaceId, path })`. One retry
after 400 ms. The marker is excluded via `.git/info/exclude` — without it the file
lands in `git status` (for Sentry — decide separately: `.git/info/exclude` if there is a `.git`).

## 7. Secrets

The reference takes tokens from `git credential fill` (a 10 min cache, reset on 401, masking in
the log with the regex `SECRET`, "never logged or sent to the panel"). `orca.secrets` is not
used. For Sentry — `orca.secrets.get/set/delete(key)` (`orca-services.d.ts:105–109`,
capability `secrets:own`), keep the principle "the token is not logged and does not go to the panel".

## 8. Logging and errors

- `orca.log(string)` is the only channel; 5 calls, all in the `catch` of background loops.
  `console.*` is not used.
- `process.on('unhandledRejection'|'uncaughtException')` is absent. The protection is local:
  each poller is in try/catch/finally with a busy flag; background `host.call`s with `.catch(() => {})`.
  Panel handler errors are not caught — Orca itself turns a throw into an error response with a `code`.

## Not found / not sure

- `deactivate` and timer cleanup — not in the reference; add for Sentry.
- Serialization of arbitrary error fields (`data`, `status`) — confirmed only from the panel's
  code, only `code` is documented in d.ts.
