# 0005 — Sentry API client: shape of errors and connections

Date: 2026-12-17. Decided by: the ORC-3 worker (a technical decision within the ticket); the separate module
`worker/connections.mjs` — approved by the coordinator.

## Context

ORC-3 criterion: "`detail` string|object → `SentryError { status, detail, code }`". The `code` field
of `SentryError` (ORC-2) is the Orca host error code: Orca uses it to decide which code the error
will reach the panel with (not from the host code list → `action_failed`). Sentry also returns a `code`
(`sso-required`, `2fa-required`…) inside an object `detail`.

## Decision

1. `SentryError.code` stays a host code (`action_failed`); the Sentry code is in `detail.code`.
   `detail` is a string as in Sentry, or an object squeezed to `{ code, message }` (`extra` can be
   large and goes to the panel). The detail text is truncated to 300 characters; the token is cut out of the text
   (`***`), even if the server echoed the header back.
2. `request(conn, path, opts)` → `{ status, data, next, previous }`; `next`/`previous` are
   `{ cursor, results }` from `Link` or `null`. The path is relative to `/api/0/`; org-scoped paths
   are built by `orgPath(org, rest)`.
3. 429 → `resetAt` in **milliseconds** epoch (from `X-Sentry-Rate-Limit-Reset`, seconds) —
   compared with `Date.now()` without conversion.
4. Network/timeout → `status: 0`. Non-JSON on 2xx (a login page, a foreign site) is an error
   "the response does not look like the Sentry API" ("ответ не похож на Sentry API"), not empty data.
5. Connection logic — `worker/connections.mjs` (`createConnections`/`registerConnections`);
   `main.mjs` only registers. `resolveConnection({ connectionId })` →
   `{ id, name, url, org, token }` — the entry point for `issues.*` handlers
   (`input.connectionId ?? activeId`). Storage mutations are serialized by a queue.
6. `connections.test` with an org token `sntrys_`: a 403 on `organizations/{org}/` is not thrown —
   the response is `{ ok: false, org: null, warnings: ['organization token has only org:ci scope'] }`;
   other errors are thrown. `ok` = both checks passed; scope warnings do not
   clear `ok`.

## Consequences

The panel distinguishes causes by `e.status` (and `e.detail.code` for the object form), not by
`e.code`. Subsequent handlers go to Sentry only via `request()` and get the connection
via `resolveConnection`.

Addendum (ORC-11): a stable error code for translation — separate from `code`, as a `[code] ` prefix in `message` (`SentryError.errorCode`); see [0007-i18n.md](0007-i18n.md).
