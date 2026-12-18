# 0008 — Trimming the Sentry event for the issue card

Date: 2026-12-17. Decided by: the ORC-5 worker (a technical decision within the ticket; the `issues.get`/`issues.event` contracts
and the `trim-event` rules are frozen in the ticket).

## Context

A Sentry event can be megabytes (frame `vars`, breadcrumbs with `data`, `request.data`, threads), while Orca accepts a handler
response of ≤ 1 MiB. Splitting into `__parts` is a safety net, but the card needs a single fast response of ≤ 900 KiB.
There are no real event sizes from the owner — the limits are taken from the ticket criteria.

## Decision

1. `worker/trim-event.mjs` is a pure function `trimEvent(raw, { maxBytes = 900 KiB })`: the response is built **from
   the whitelisted fields** of the contract, so `vars`, `registers`, `debugmeta`, `_meta`, `packages`, `sdkUpdates`, and
   also `request.cookies`/`request.env`, `sdk`, `fingerprints` and the rest are not copied at all. The raw object
   does not get into the response.
2. Per-part limits: frame context — lines `lineNo ± 2` (≤ 5; without `lineNo` — empty), a context line ≤ 300
   characters (minified JS), other strings ≤ 1 KiB (`message`/`value` ≤ 8 KiB); breadcrumbs — the last 100,
   `data` > 1 KiB → `{ truncated: true }`; `request.data` > 4 KiB → a string truncated to 4 KiB; tags ≤ 200,
   headers ≤ 100, exception values ≤ 50, threads ≤ 100.
3. Order: frames **and exception values** — newest-first (as in the Sentry UI), except `platform === 'python'`.
   A single `stacktrace` entry (a message with `attach_stacktrace`) → an exception value with `type: null`.
   `threads` — only if the entry exists: `{ values: [{ id, name, current, crashed, frames }] }`.
4. Budget: if after the limits the JSON is > `maxBytes`, step by step — frames of non-crashed threads → all threads →
   breadcrumbs down to 30 → context of system frames → stacks longer than 100 frames down to the first 50 + last 50 →
   request headers and body → all context → all breadcrumbs; the last line of defense — exception values without frames.
   Applying the budget is `truncated.size: true` (the panel shows a warning).
5. `truncated` — counters of what was trimmed: `vars`, `registers`, `context`, `lines`, `strings`, `pairs`, `tags`,
   `breadcrumbData`, `requestData`, `frames`, `threadFrames`, `threads`, `exceptions`, `breadcrumbs: { total,
   kept }`, `removed: ['debugmeta', '_meta', 'packages', 'sdkUpdates']` (what was in the event), `size`. A small event
   without heavy parts → `{}` or only these keys.
6. `issues.get` — the list's `toIssue` fields without `level`/`stats` + `firstRelease`/`lastRelease` (`{ version, shortVersion }
   | null`) + `tags: [{ key, name, totalValues }]` (≤ 100). `id` and `eventId` are validated before the request (`id` is
   `[\w.-]{1,64}`, but not made only of dots: `new URL` would collapse `.`/`..` as a path segment; `eventId` — the aliases
   `latest|oldest|recommended` or hex/uuid) — `..` and `/` do not reach the Sentry path. `collapse=adjacentEvents` is not
   passed: prev/next are needed for navigation.
7. Panel: the `issue` view (`state.issueId`, `state.eventId` — the requested alias or id, "Refresh" ("Обновить") re-reads
   exactly that one). "Back" ("Назад") returns the list without reloading (otherwise the "More" ("Ещё") pages would be trimmed down to the first one) with the
   previous scroll, filters and selection. latest/oldest are inactive when there are no neighbors in that direction.

## Consequences

A new event field in the card — an edit of the whitelist in `trim-event.mjs` and of the test. The full event (vars, all threads) is
only in Sentry via "Open in Sentry" ("Открыть в Sentry"). The tab (ORC-6) reuses the same view and responses.
