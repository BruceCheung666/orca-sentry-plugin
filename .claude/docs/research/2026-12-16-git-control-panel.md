# Research: the Git Control panel (the reference for the Sentry plugin's UI)

Date: 2026-12-16. Source: `/tmp/orca-git-ext-src/repo` (SatangBudsai/orca-git-extension
v0.17.1), line numbers are by `panel/app.js` and `panel/style.css` of this snapshot.
Question: how the reference's panel is built (transport, sidebar vs tab, rendering, theme, tests,
build) and what of it to carry over into Orca Sentry.

## Short answer

The panel is a single `panel/app.js` (plain JS, no dependencies), shared by the sidebar
(`index.html`) and the tab (`tab.html`); the difference is the constant
`IN_TAB = hasOrca && !!window.orca.document`. The transport is one `request()` function on top of
`orca.plugin.request` with a fallback to `host.call('plugin.request')` and `__parts` stitching.
Rendering is an `h()` helper over `createElement` + `textContent` (no escaping needed),
`innerHTML` only for static SVG icons and its own markdown. Theme — three
`--orca-*` variables → derived `color-mix`, light mode by background brightness via
`html.light`. Tests — hand-written PASS/FAIL scripts + puppeteer-core e2e with a mocked
`window.orca`.

## 1. Transport (`app.js:177-203`)

`request(name, input, timeoutMs = 30000)`:
- `if (!hasOrca) throw` — outside Orca there are no requests.
- `input = JSON.parse(JSON.stringify(input ?? {}))` — strips `undefined` (Orca rejects it
  as invalid input). The worker does the same with the response.
- `send`: `window.orca.plugin?.request(name, input, { timeoutMs })`, otherwise
  `host.call('plugin.request', { name, input, timeoutMs }).output`.
- Stitching: `out.__parts → { id, count }`, `text = out.part`, a loop
  `send('answer.part', { id, index })` for 1..count-1, `JSON.parse(text)`.
- Errors: `e.code` is **not** parsed in the panel — only `/changed or is no longer
  approved/i` in `e.message` → a banner "plugin updated — Reload". The rest is `toast(msg,
  'error')` in `run()`.
- Timeouts: 30 s default, 120 s for network operations, 3/10/20 s in specific spots.
- There is no request queue/deduplication; there is refresh deduplication: `refreshAll` — a `refreshing`
  promise + one deferred repeat (`pendingRefresh`), races on context change are solved
  by the check `if (repo !== state.repo) return` after `await`.

Worker events: `window.orca.plugin?.on?.('ui.show'|'reviews.changed', …)`; the worker sends
`orca.panels.post`. Push is duplicated by a pull mechanism (`ui.pending` on start and after
800 ms); for a hidden panel the event is deferred into `queuedUi` and applied on show.
Orca events: `window.orca.on('workspace.changed', …)` + safety `setInterval`s
("the event may not arrive").

## 2. Sidebar vs tab

- `IN_TAB` (`app.js:179`). `index.html` — `body.side-panel`; `tab.html` — `body.wide` with
  `aside#side` and `.wide-main`. One `app.js` is attached to both.
- Branches: the set of tabs, `renderSide()` only in the tab, the "open in tab" button only in
  the sidebar → `request('tab.open', …)`, `body.compact` at `innerWidth <= 820` in the tab
  (a narrow tab is laid out like the sidebar, `style.css:1338`). Grid `.wide-body`
  `var(--side-w,260px) 1fr`, `@media (max-width:820px)` — `#side` becomes a drawer.
- The tab document: `window.orca.document.get()` → `JSON.parse(doc.content.text)` — the tab
  is bound to the context from the file and does **not** follow focus.
- Visibility: `visibilitychange` + `ResizeObserver` (a hidden tab collapses to 0×0) +
  `pagehide`; `isShown()` = visible && innerWidth>0 && innerHeight>0.

## 3. UI code structure

- `h(tag, props, ...children)` (`12-26`): `class`, a `style` object, `on*` → listener,
  a property if `k in el`, otherwise an attribute; children — `Node` or a text node, `null/false`
  are skipped, arrays are flattened. `clear(el)` = `replaceChildren()`.
- `innerHTML` only: `icon()` for the static `ICONS`, the SVG graph, markdown with a local
  `esc` `[&<>"']`.
- Routing: `state.tab` + a table `views = { changes: viewChanges, … }`; each view is an
  async function returning a `div.view`; `renderSeq` protects against "a stale view
  landed on top of a new one"; `data-editing` — a form with focus is not redrawn by a background
  refresh; skeleton rows on the first render.
- `toast(msg, kind='ok'|'error', ms, action)` — a `div.toast` in `#toasts`, 2.6 s / 9 s for
  error, an optional action button.
- `renderBanner()` — state/warning above the content.
- `dialog({ title, message, fields, ok, danger, cancel, stack })` → a Promise of values or
  `null`; fields text/textarea/select/check + `suggestions`. `confirmBox()` → boolean.
  Infrastructure: `closeOverlays(sel)` calls `el.dispose`, `isTopOverlay` for Esc.
  The z-index ladder: backdrop 44 < drawer 45 < overlay 55 < stacked 56 < menu 57 < toast 60.
- `menu(anchor, items)`: items `{label, icon, onClick, danger, disabled, hint, badge,
  items}` | `'-'` | `{header}`; anchor — an element or `{x,y}` (right click); keyboard ↑↓→← Esc.
- Its own CSS `zoom` system and its own tooltips — excessive for Sentry.

## 4. Theme (`style.css:9-79`, `app.js:9230-9243`)

- `--bg: var(--orca-background, #111216)`, `--fg: var(--orca-foreground, #e6e7ea)`,
  `--danger: var(--orca-destructive, …)`. Surfaces — `color-mix(in srgb, var(--fg) N%,
  var(--bg))`: `--raised` 3.5%, `--card` 6%, `--card-hi` 10%, `--line` 10%, `--line-hi`
  18%; text `--t1/--t2/--t3` = 92/62/42%. `html:not(.light)` softens the dark theme,
  `html.light` overrides the accents + `color-scheme: light`. Font `12.5px/1.45
  system-ui`, `--mono: ui-monospace, 'Cascadia Code', 'SF Mono', Menlo, Consolas`.
- `syncTheme()`: a hidden probe div with `background: var(--orca-background, var(--bg))` →
  `getComputedStyle` → relative luminance (sRGB linearize) →
  `html.classList.toggle('light', lum > 0.4)`; skipped at alpha 0. Subscriptions:
  `MutationObserver` on `<html>` (style/data-theme) and `<head>` (Orca may rewrite
  `<style>`), `matchMedia('(prefers-color-scheme: light)')`.

## 5. State and settings

- The panel does **not** touch `orca.storage`/`settings` directly. UI state is `localStorage`
  with a prefix (`store.get/set`): the current tab, density, snapshot caches.
- `settings`/`storage` are read only by the worker via `host.call`; `onDidChange` is not
  used anywhere — changes are picked up by rereading on the next action.

## 6. Tests (`tests/`)

A separate `package.json` with the single dev dependency `puppeteer-core`. No runner:
each file is a script with `ok(cond, name)` → PASS/FAIL and an exit code. Two levels:
- **Worker without a browser**: import `worker/main.mjs`, call `default(fakeOrca)`, where
  `fakeOrca = { panels: { handle: (n,f) => handlers[n]=f, post(){} }, host: { has: () =>
  false, call: async () => ({}) }, commands, events, log }`; the test calls `handlers.X(...)`.
- **Page E2E**: the same worker in Node with a mock host, headless Chrome;
  `page.exposeFunction('__orcaRequest', …)` proxies into `handlers[name]`, errors
  are serialized `{ error, code }`; `evaluateOnNewDocument` sets `window.orca =
  Object.freeze({ api, plugin: { request }, document: { get, onDidChange }, host: { has,
  call }, on })`; the panel files are served via `setRequestInterception` from a fake host
  `http://gitx.test/`; console errors are collected.

## 7. Build (`tools/build.mjs`, 42 lines)

Reads `style.css`, `app.js`, the locales; CSS: `</style` → `<\/style`; JS: `</script` →
`<\/script`; in `tab.html`/`index.html` it strictly expects `<link rel="stylesheet"
href="style.css" />` and `<script type="module" src="app.js"></script>` (fails otherwise) — they
are replaced by inline blocks, a "Generated… Do not edit" comment is added in `<head>`.
The output is committed and specified in the manifest as `entry`. The source HTML stays for dev/e2e.

## 8. What to carry over / what is excessive for Sentry

**One-to-one**: the whole `request()` (guard, JSON normalization, fallback, `__parts`,
detection of "plugin updated"); `IN_TAB` + one `app.js` for two HTMLs; reading the context from
`document.get()`; `isShown()`; `queuedUi`; `h()/clear`, `toast`, `dialog/confirmBox`,
`menu` (without submenus), the z-index ladder; CSS tokens → `color-mix` and `syncTheme` with three
subscriptions; `refreshAll` with one deferred repeat and the "context changed after
await" check (for Sentry — connection/project/issue instead of repo); build.mjs without locales;
the test scheme "worker as a module + fake orca + puppeteer".

**Excessive**: zoom and its own tooltips; i18n; `followFocus`/repository pin; the tabs' snapshot cache and
`liveSlot`; the `graph.visible` report; the `ui.pending` pull duplicate (`plugin.on` + one
state request on start are enough); markdown via innerHTML; fake-CLI stubs — instead of them a mock
`fetch` to the Sentry API.

**Not found**: handling of `e.code` in the panel; `storage`/`settings.onDidChange`; node:test.
