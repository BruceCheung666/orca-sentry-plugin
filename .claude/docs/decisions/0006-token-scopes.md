# 0006 — Token scopes: where they are stored and when they are refreshed

Date: 2026-12-17. Decided by: the ORC-10 worker (a technical decision within the ticket; the `can()` contract and
the scope map are frozen in the ticket).

## Context

The panel must know the scopes of a connection's token to render unavailable actions as inactive
(ORC-7). Scopes come only from `GET /api/0/` (`auth.scopes`), which `connections.test` already makes;
the ticket does not allow new requests to Sentry. The token lives only in `orca.secrets`.

## Decision

1. Storage `connections.v1.connections[]` gets `scopes: string[]`, `tokenKind:
   'user'|'org'|'integration'`, `checkedAt: number` (ms epoch) — nothing derived from the token.
   `tokenKind`: `sntryu_` → `user`, `sntrys_` → `org`, otherwise if `GET /api/0/` has `user` → `user`,
   if not → `integration`. `connections.list` returns the fields as is; `connections.test` adds
   `tokenKind` to the response.
2. `connections.test { id }` writes the fields to storage only if the **saved** token
   and URL were checked (verified inside the mutation queue): testing values from an open dialog does not touch storage.
   The event `connections.changed` — only if `scopes`/`tokenKind` changed, so that a repeated
   check does not redraw the issue list.
3. "Check" ("Проверить") in the dialog goes before `save`: the result is kept in the worker's memory (up to 16 entries) by
   the key sha256(url + token). `save` of the same token and URL takes it; otherwise — a new token or
   a different URL resets the fields until the next check; editing the name/org without a token keeps them.
   The hash does not go to storage or logs; after a worker restart the cache is empty.
4. `warnings` — `missing scope <s>` for each scope of the map in its order (`event:read`,
   `event:write`, `org:read`, `project:read`, `member:read`, `team:read`); `sntrys_` — the previous
   single warning. The panel groups them by sections of the Sentry form.
5. The scope hierarchy (`event:admin` ⊃ `event:write`) is not expanded: the Sentry token form itself
   grants the lower levels together with the upper one; `can()` is a plain `includes` per the
   contract.

## Consequences

- Without "Check" ("Проверить") after a token change the badge shows "not checked" ("не проверено"), `can()` → `null` (actions
  are allowed) — ORC-7 handles a 403 on an action as an ordinary error.
- The scope map is duplicated: `SCOPES` in `worker/connections.mjs` and `SCOPE_MAP` in `panel/app.js`
  (the build inlines only `REQUESTS` into the panel); change both together.
