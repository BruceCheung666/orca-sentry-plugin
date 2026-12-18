# Decisions — architectural and product decisions (ADR)

One decision — one file `NNNN-<slug>.md`: context, decision, consequences, date and
who decided. An owner decision is recorded immediately; a revision is a new ADR linking
to the old one (do not rewrite the old one, mark it "superseded by NNNN").

| ADR | Decision |
|---|---|
| [0001-mvp-shape.md](0001-mvp-shape.md) | MVP shape: sidebar + tab via a marker file, HTML UI, tokens in `orca.secrets`, self-hosted ≥ 24.x, "trigger" = issue actions, notifications about new issues |
| [0002-release-model.md](0002-release-model.md) | Changesets without npm: a ticket adds `.changeset/<slug>.md`, release is `node tools/release.mjs` (bump `version`, CHANGELOG), the tag is created on the owner's word |
| [0003-ui-plain-js.md](0003-ui-plain-js.md) | UI is plain HTML/JS with `h()`, no React and no bundler; own DOM helpers (mini-jQuery) are introduced by the precedent of repeats |
| [0004-biome.md](0004-biome.md) | Biome is the formatter + linter (`useBlockStatements`), the only dev dependency; gate `bun run format && bun run check`, pre-commit hook |
| [0005-sentry-client-errors.md](0005-sentry-client-errors.md) | Sentry client: `SentryError.code` is the Orca host code, the Sentry code is in `detail.code`; `request()` → `{ status, data, next, previous }`, `resetAt` in ms; connections — `worker/connections.mjs` + `resolveConnection` |
| [0006-token-scopes.md](0006-token-scopes.md) | Token scopes: `scopes/tokenKind/checkedAt` in storage after "Check" ("Проверить"); check in the dialog before save — in-memory cache by sha256(url+token); a new token resets it; `can()` is for UI only |
| [0007-i18n.md](0007-i18n.md) | ru/en translations: language from `window.orca.locale`, catalogs `locales/*.json` (i18next subset), worker error code as a `[code]` prefix in `message`, the worker does not know the locale |
| [0008-event-trim.md](0008-event-trim.md) | Event for the card: `trimEvent` from whitelisted fields, per-part limits and a 900 KiB budget by steps, `truncated` — counters; frames and exceptions newest-first (except python); "Back" — the list without reloading |
| [0009-notify-poller.md](0009-notify-poller.md) | Polling for new issues: `diffNew` + storage `notify.v1:<id>`, 429 → pause until `resetAt`, notification language — the panel sends `notify.locale`, the worker renders with `createI18n` over the catalogs and keeps `notify.locale` in storage |
| [0010-issue-actions.md](0010-issue-actions.md) | Issue actions: `issues.update` — strict whitelist of `ids`/`patch` before the network, PUT only with `id`, re-read into the `issues.get` format; the panel — optimistic update with rollback, ignores its own `issues.changed` |
| [0011-panel-modules-router.md](0011-panel-modules-router.md) | Panel: ESM modules `core/` + `views/` + `shell.js`/`app.js`, the build concatenates by an explicit `MODULES` into one `<script>` (`import`/`export` stripped, duplicate names are an error); router `{ name, params }` with the "Back" stack in the router itself, not in `location`; build — blocks under file banners, in commits, freshness — `build.mjs --check` in the gate (ORC-21) |
| [0012-tab-marker-layout.md](0012-tab-marker-layout.md) | Tab: marker `Sentry.sentry` (`tab.open`: workspace → git exclude via `commondir` → `editor.open`), event `tab.show`, replaceable `layout` in `shell.js` + `layouts/tab.js`, pinned connection `pickConn` |
| [0013-open-frame.md](0013-open-frame.md) | Frame → editor: frame path normalization, suffixes at the workspace root (`stat` + `realpath` inside the root), `orca file open --line --column` via `execFile`, fallback `editor.open` without a line |
| [0014-kit.md](0014-kit.md) | kit for Orca plugin panels (`kit/panel/`): `Component` (one level of inheritance, lookup in `root`, auto-unsubscribe) and `Outlet`, `ctx` without a container, `createStore` + `select` (serializable), `createQueryKit` over `@tanstack/query-core` (key = `[handler, input]`, retries by codes, own `focusManager`, invalidation by worker events), layout slots, logger/DevTools; build: vendor → `__kit` → panel; mutations with a secret leave no trace in the cache or logs; migration order: slots → card → list → connections → removal of `core/state.js`; supersedes parts of 0011 items 2–6 and 0012 items 5–7 |
