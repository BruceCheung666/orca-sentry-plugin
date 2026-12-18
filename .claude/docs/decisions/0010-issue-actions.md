# 0010 — Issue actions: a single mutation point, optimistic update with rollback

Date: 2026-12-17. Decided by: the ORC-7 worker (a technical decision within the ticket; the `issues.update` contract and the action
mapping table are frozen in the ticket).

## Context

`PUT organizations/{org}/issues/` without `id` in the query applies the update to all issues matching the filter — one mistake in building the
request changes the owner's data in bulk. The PUT responds only with the applied fields, while the contract promises
`updated: [<issue as in issues.get>]`. An action changes a list row and the card in two panels (sidebar and tab).

## Decision

1. **Worker** — `worker/actions.mjs` (`registerActions`): `issues.update`, `members.list`, `teams.list`, `users.me`.
   The input is checked **before** `resolveConnection` and the network: `ids` — a non-empty array of numeric group ids (≤ 25, duplicates
   are collapsed), `patch` — only the contract's fields with strict values (`status` resolved|unresolved|ignored,
   `substatus` archived_until_escalating|archived_forever, `statusDetails` only `inNextRelease: true` or
   `ignoreDuration` in minutes, `assignedTo` `user:<id>|team:<id>|''`, booleans `isBookmarked/hasSeen`); anything else
   (`merge`, `discard`, `priority`…) is an error, not a silent skip. Combinations are consistent: `substatus` — only with
   `ignored`, `inNextRelease` — only with `resolved`, `ignoreDuration` — only with `ignored` without `substatus`. An input error — `code` and `errorCode` `invalid_params`
   (an Orca host code reaches the panel as is).
2. After a successful PUT — the event `issues.changed { ids, connectionId }` and re-reading each issue (`GET issues/{id}/`, 4
   in parallel) into the `issues.get` format. A re-read failure does not cancel a successful PUT: the issue is simply not in `updated`.
3. The Assign reference data is cached for 5 min by `kind|id|url|org`. `members.list` skips invited members without an account
   (`user: null`). `users.me` — the path `users/me/` outside the org (so in the ticket and research §5): 403 `user-required` /
   "requires a user" → `null`, other errors are an error. The panel does not ask it for `tokenKind` integration/org and there also
   hides Bookmark and Mark as seen (per-user in Sentry).
4. **Panel** — the patch is built only by `actions.<name>(ids, arg)`; `updateIssues` takes a snapshot of the action's fields for all
   copies of the issue (list row, card), applies the optimistic state, on the response merges into the row only the action's
   fields (`issues.get` has no row `level/stats`), and replaces the card entirely. An error — rollback and `toast(errText)`;
   on 403 — plus the hint `scopeHint('event:write')`; on timeout — not a rollback but a re-read of `issues.get` (the PUT may
   have gone through). While an action is in progress for an id, a new one is not accepted, buttons and menu items are inactive (a double click on Resolve
   would otherwise send Unresolve too). `connectionId` is fixed when the button/menu is drawn and passed as the third argument
   `actions.<name>(ids, arg, connectionId)`; if the connection was switched while a confirm or menu was open, the PUT is not sent,
   and the response and rollback are applied only to copies of the same connection.
5. The panel skips `issues.changed` of another connection; for its own PUT it ignores it (ids are marked before the request, 60 s): otherwise Resolve would immediately remove
   the row from `is:unresolved`. For someone else's (another panel) — re-read the affected rows and the card via `issues.get`
   (≤ 10). A resolved/archived row before the list refresh is struck through with its status.
6. `menu()` got a `title` on an item and `opts.search` (a filter field on top); the Archive and Assign submenus — a new menu on
   the same anchor. Archive forever — via `confirmBox()`.

## Consequences

A new action is a row in the panel's `actions` and, if a new PUT field is needed, an edit of the `checkPatch` whitelist and of the test;
bulk actions will require lifting the 25-id ceiling and re-reading one by one (Sentry accepts up to 1000 ids).
