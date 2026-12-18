# 0009 — Polling for new issues and the notification language

Date: 2026-12-17. Proposed by: the ORC-8 worker; accepted by the coordinator (importing `../panel/i18n.js`, catalogs via `readFileSync`, keeping `notify.locale` in storage — the brief's prohibition concerned only issue bodies).

## Context

The worker lives permanently (there is a `statusBarItems`) and polls the active connection once every 3 minutes. The text of the system
notification is formed by the worker, but it does not know the locale (ADR 0007: `window.orca.locale` exists only in the frame, there is no change event).

## Decision

1. **Language.** On load the panel calls `notify.locale { locale: window.orca.locale }`; the worker does `pickLocale`,
   keeps the language in memory and renders the text via `createI18n(locale, catalogs)` from `panel/i18n.js` (pure ESM, the same
   module and the same `locales/*.json` — no i18n copy-paste; the worker reads the catalogs with `readFileSync`). Keys — the `notify.*` area.
2. **Storing the language.** The chosen language is written to storage `notify.locale` (`'en' | 'ru'`) and read at worker start:
   without it, after an Orca restart notifications would come in English until the panel is first opened. The language is not a secret and not Sentry
   data. No value → `en`.
3. **Polling.** `POLL_MS = 180 000`, the first cycle after `FIRST_DELAY_MS = 15 000` (the test override is
   `ORCA_SENTRY_POLL_MS`), a `busy` flag, `deactivate()` clears all timers. The request — `issues/` with `query=is:unresolved`,
   `sort=new`, `limit=25`, `collapse=stats`. Only the active connection; changing the active one resets the "N new" counter.
4. **New vs known** — `diffNew` in `worker/poller.mjs` (the first cycle without notifications, `FORGET_AFTER_MS` 24 h).
   Storage `notify.v1:<connectionId>` = `{ knownIds, checkedAt }`, without issue bodies. The write is before showing notifications:
   on a storage failure it is better to skip a notification than to send it every cycle.
5. **429** — `pausedUntil = resetAt` (from `X-Sentry-Rate-Limit-Reset`, no further than an hour), scheduled and manual checks
   are skipped, the reason is in the status bar tooltip.
6. **The "N new" counter** accumulates in the worker's memory and is reset by the first page of `issues.list` (without `cursor`) — the worker
   wraps `handle` for `registerIssues`, `issues.mjs` does not change. On the event `issues.changed { fresh,
   checkedAt }` the panel shows a badge and the check time, and does not reload the list itself (a panel with `whenHidden: keep` would otherwise
   reset the counter while the user is not looking).
7. **Text from Sentry** in a notification/tooltip is a flat string: control and invisible characters are replaced with a space,
   `title` ≤ 160, `project.slug` ≤ 40.

## Consequences

A new key area `notify.*` in both catalogs; new requests `notify.check`, `notify.locale`, the event
`issues.changed`; the command `checkNow`. The worker's knowledge of the language is limited to the panel having been opened at least once. Storage is cleaned
only by `FORGET_AFTER_MS` inside the connection key; the key `notify.v1:<id>` of a deleted connection remains (small JSON).
