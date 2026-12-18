# 0011 — Panel: modules in the sources, a screen router on its own state

Date: 2026-12-17. Decided by: the ORC-13 worker (option B from the ORC-12 research — an owner decision of 2026-12-17; the split
into modules is at the worker's discretion within the ticket).

## Context

`panel/app.js` grew to ~2470 lines: navigating it required reading in chunks, and tickets ORC-5/7/8 conflicted in
one file. The tab (ORC-6) and the following screens (ORC-12) would double the size. Constraints: the Orca web client loads the frame as
a single sandboxed document (pitfalls), there are no bundlers or npm packages (ADR 0003, guardrail 1), browser history
(`location.hash`/`history`) in the Orca frame has not been verified.

## Decision

1. **The sources are valid ESM with explicit `import`/`export`**; the build is still a single `<script type="module">`.
   A refactoring without a behavior change: functions were moved whole, only the navigation calls were edited.
2. **Structure of `panel/`:**
   - `i18n.js` — as before (the worker `notify.mjs` also imports it); comes first in the build.
   - `core/` — a layer with no knowledge of screens: `dom.js` (`$`/`h`/`append`/`clear`/`icon`), `errors.js` (`errText`/`errCode`),
     `overlays.js` (`toast`/`dialog`/`confirmBox`/`menu`), `transport.js` (`REQ`, `request` with response parts,
     the "plugin updated" banner), `external.js` (`openInSentry`), `theme.js`, `router.js`, `state.js` (shared state:
     `state`, `iss`, `card`, `notif`), `format.js` (time, numbers, sparkline), `scopes.js` (`can()`, the scope map).
   - `views/` — one per screen: `connections.js`, `issues.js` (list and toolbar), `notify-bar.js` (ORC-8), `issue.js`
     (card: loading, header, event navigation), `issue-sections.js` (event sections: stack trace, tags,
     breadcrumbs, request, context), `actions.js` (ORC-7 actions: optimistic update, menu, Assign).
   - `shell.js` — the header and `render()` (the `views` registry); `app.js` — the entry: theme, subscriptions to worker events, start.
   A module ≤ ~700 lines, one responsibility; `core/` does not import `views/`.
3. **Router (`core/router.js`, no DOM and no imports — Node tests take it).** A route is `{ name, params }`;
   a string `issues` | `connections` | `issue/<id>?event=<eid>` (`routeToString`/`parseRoute`, unknown or broken →
   `issues`). The current route and the "Back" stack (≤ 50) live in the `router` object (`router.current`, `router.stack`), not in
   `location`/`history`. API: `go(route)` — onto the stack and render; `back(fallback)` — from the stack; `replace(route)` —
   a redirect from a view without a stack and without rendering (formerly `state.view = …` inside a view); `update(params)` — an edit of the
   current route's params without rendering (changing the event in the card — formerly `state.eventId = …`). Rendering is done by the function
   registered via `router.mount(render)` in `app.js`: so views call `router.render()` without importing `shell.js`.
   `state.view`/`issueId`/`eventId` are removed: the screen is `router.current.name`, the issue is `params.id`, the event is `params.event`.
   The list scroll for "Back" from the card is `state.backScroll`, filters/"More" pages/selection are in `iss`
   (as in ADR 0008).
4. **How the build concatenates (`tools/build.mjs`).** `MODULES` is an explicit ordered list (dependencies before
   dependents, `app.js` last). `bundleModules` strips `import` and `export` (all modules share one scope)
   and **fails** on a duplicate top-level name or an import of a module outside the list; then the placeholders
   `/*@protocol*/` (in `core/transport.js`) and `/*@catalogs*/` (in `i18n.js`) are substituted as before. A repeated
   build is idempotent (`tests/build.test.mjs`).
5. **Cycles between screens are allowed** (`issues` ↔ `actions` ↔ `issue`: a list row calls the menu, an action
   redraws the row) — only between function declarations. A module's top-level code does not access other modules'
   `const`s during evaluation; the `MODULES` order guarantees this, a test executes the built code before start (no TDZ).
6. **Rule: a new screen = a new module in `views/` + a route in `ROUTES` (`core/router.js`) + a row in `views`
   (`shell.js`) + a row in `MODULES`.** A new shared piece goes into `core/`. A module without a row in `MODULES` is rejected by a test.
7. Tests: `tests/router.test.mjs` (parsing/building, unknown → `issues`, the stack), `tests/build.test.mjs` (the module
   list, the 700-line limit, duplicates, importing all modules in Node without a DOM), `tests/i18n.test.mjs` (Cyrillic and `t()`
   keys — across all modules from `MODULES`).

## Consequences

- The tab (ORC-6) adds a route from the marker file and a `layout` module; the `_IN_TAB` stub in `core/transport.js` stays as is.
- The `SCOPE_MAP` comment in `worker/connections.mjs` ("in sync with … panel/app.js") is now about `panel/core/scopes.js`.
- The `index.html` sources contain one tag `<script type="module" src="app.js">` — `i18n.js` is connected by import.

## Addendum (ORC-16): styles — the same modules, `@layer` layers, the theme as a separate layer

Date: 2026-12-17. Decided by: the owner ("css variables and styles are better moved into separate files", "centralize the theme",
"split css into layers"); the ORC-16 worker chose the per-module layout. The panel's appearance does not change — only a move.

1. **Layout.** Shared files — `panel/styles/`: `theme.css` (layer `theme`: the whole palette, `--orca-*`, `html.light`,
   `color-scheme`, `--on-accent`/`--scrim*`), `tokens.css` (`tokens`: radii, z-index, easing, fonts), `base.css`
   (`base`: reset, typography, header, keyframes, reduced-motion), `overlays.css` (`overlays`: toasts, dialogs, menus),
   `components.css` (`views`: `.btn`, `.empty`, `.badge`, `.icon-btn`, banner). Screen styles — next to the module:
   `views/<name>.css`, `layouts/tab.css` (layer `layout`). `panel/style.css` is deleted; a file ≤ 400 lines, one area.
2. **Build.** `STYLES` in `tools/build.mjs` — `[layer, file]` pairs modeled on `MODULES`; `LAYERS` — the layer order
   (`theme, tokens, base, overlays, views, layout`). The build puts `@layer …;` as the first line and wraps each file
   in `@layer <layer> { … }` — the sources have no wrapper and no indent; there are no unlayered styles in the document. A `.css` under `panel/` without
   an entry in `STYLES` and an entry without a file are a build error. `index.html`/`tab.html` carry one placeholder tag
   `<link rel="stylesheet" href="app.css">` (like `app.js`), the build replaces it with an inline `<style>`.
3. **Rule: a new screen = `views/<name>.js` + `views/<name>.css` + rows in `MODULES` and `STYLES` (layer `views`).**
   A new color/palette — only `theme.css`; a new size/font — `tokens.css`. A test (`tests/build.test.mjs`): no
   color literals and no `--orca-*` outside `theme.css`; variables are declared only by `theme.css`/`tokens.css` (the exception is
   `--lvl`, a parameter of the `.issue` component); `tests/styles.test.mjs`: every class from CSS exists in the panel's modules/HTML.
4. **Layers change the cascade.** A later-declared layer wins regardless of specificity. Before, `.icon-btn:hover`
   (0,2,0) overrode `.issue-open` (0,1,0); with separate layers `.issue-open` would win. Therefore the shared components
   (`components.css`) sit in the `views` layer before the screens — next to those they override by specificity. A rule for
   new files: a rule that must override by specificity a rule of another file lives in **the same layer**.
   A trap: `overlays` comes before `views`, so a future `.dialog .btn` in `overlays.css` will lose to `.btn` from
   `views` — keep a component in the same layer as those that override it. Between layers rely on the layer order.
   **The host's unlayered styles are stronger than any of our layers.** The Orca frame template inserts, without a layer,
   `:where(html.light){color-scheme:light}` / `:where(html.dark){color-scheme:dark}`, and the host keeps a class
   `light`/`dark` on `<html>`: the `color-scheme` from `theme.css` is effectively set by the host class (it diverges from our brightness probe
   only when they do not match; it affects scrollbars and native controls) — accepted as is. Today the unlayered stuff from
   the host is `--orca-*` and `color-scheme`; "0 inversions" applies only to our layers.
5. **Theme in JS.** `core/theme.js`: `initTheme()` — the first sync (`html.light` by the brightness of `--orca-background`) and
   all subscriptions to theme changes (two `MutationObserver`s, `prefers-color-scheme`, `orca.on('theme')`); `app.js` calls it
   in one line.
6. **Why not `@scope`.** Its Baseline is too fresh for the Orca web client on a phone; `@layer` and `color-mix` have the same
   level of support that the panel already requires. CSS nesting (`&`) is a separate ticket (ORC-17).

## Addendum (ORC-17): CSS rules — nesting and class names

Date: 2026-12-17. Decided by: the owner (a proposal: "split css into layers or other modularity mechanisms"); the ORC-17 worker
condensed the rules into a list. The panel's appearance does not change — only the grouping of rules inside files.

1. **What lies where** (a repeat of the ADR above, in one line): the palette — `styles/theme.css`, sizes/fonts —
   `styles/tokens.css`, shared components — `styles/components.css` (layer `views`), overlays — `styles/overlays.css`,
   a screen — `views/<name>.css`, the tab layout — `layouts/tab.css`. The layer order is `LAYERS` in `tools/build.mjs`.
2. **Nesting is native, with `&`; no preprocessors and no `@scope`.** The rules of one component (the root class/tag and
   everything tied to it: states, child elements, the component's `@media`) go in one block:
   - states and modifiers — `&:hover`, `&.active`, `&[aria-expanded='true']`, `&::before`;
   - child elements — `& .c-msg`, `& > summary` (a combinator after `&` — only with a space);
   - **depth ≤ 3** rules (`.menu` → `& button` → `&:hover`); deeper — move out into a separate block or write
     a compound selector (`&.ok svg`) instead of another level;
   - **no `&` name concatenation** (`&-title`): native CSS does not support it, and the class cannot be found by search;
   - **always with `&` at the start of a nested selector**: `.a { .b {} }` is valid strict syntax (Chrome 112 /
     Safari 16.5), but `.a { div {} }` (a selector starting with a tag name) works only in "relaxed nesting" (Chrome 120 /
     Safari 17.2), above our threshold. So as not to remember the differences, we write uniformly `& .b`, `& div`;
   - **the parent's declarations go before the nested rules**: after them, in older engines (before CSSNestedDeclarations), they are hoisted
     to the start of the parent's rule and the cascade order changes;
   - **the parent is a single selector.** `.a, #b { & .c {} }` expands to `:is(.a, #b) .c` with the highest specificity
     of the list (`.a .c` would get the specificity of `#b .c`) — we do not nest such lists, they stay flat. A list
     in a nested selector (`& th, & td`) is safe: each item expands separately;
   - blocks without their own declarations are allowed (`.crumb { &.lvl-error .c-cat {} }`) — this is grouping.
   The order of blocks inside a file is preserved; a rule that must override by specificity a rule of another file stays
   in the same layer (item 4 above), nesting does not change that.
3. **Class names — by area.** A new class gets a component prefix: `.crumb-*`, `.frame-*`, `.iss-*`/`.issue-*`,
   `.conn-*`, `.dialog-*`. States — short modifier classes on the root (`.active`, `.open`, `.selected`), as
   now. Existing names (`.c-msg`, `.ctx-line`, `.sec`, …) are not renamed — that is an edit of the JS views; when
   a view is edited anyway, the name may be brought in line with the rule in the same commit. A dead class is caught by
   `tests/styles.test.mjs`.
4. **Nesting check.** `tools/css-nesting.mjs` expands nesting into flat records
   `layer | @media | selector | property: value` and computes specificity per Selectors 4 (`:is/:not/:has` — the maximum
   of the arguments, `:where` — 0). `node tools/css-nesting.mjs [git-ref]` — a **manual run before committing** a styles
   edit (for example, `node tools/css-nesting.mjs main`; it is not part of the gate, it needs a git-ref) compares the `STYLES` files of the working
   tree with `ref` (`HEAD` by default): the set of declarations matches, the specificity of each also, and the order of declarations among selectors of equal
   specificity that can converge on one element (one property family; different tags — for example
   `table` and `input` — will not converge) is preserved. **In the gate** — `tests/css-nesting.test.mjs`: it checks the
   expander itself and forbids violations of item 2: depth, `&` concatenation, a list in the parent, `&` not at the start of a selector,
   declarations after nested rules.
5. **Browser support.** Native nesting (with `&`): Chrome/Edge 112, Safari 16.5, Firefox 117. The panel already
   requires `color-mix()` (Chrome 111, Safari 16.2) and `@layer` (Chrome 99, Safari 15.4), so the threshold rises from
   Safari 16.2 to **16.5** and from Chrome 111 to **112** (the Orca web client on a phone); desktop Orca
   (Electron/Chromium) is above the threshold. No `@scope`, relaxed nesting or `@nest`. In a browser without nesting the parent's
   declarations are kept, only the nested rules (states, child elements) are dropped — there is no explicit fallback.

## Addendum (ORC-21): inline stays, the build is readable and verifiable

Date: 2026-12-17. Decided by: the coordinator based on the ORC-21 research (option B; the full report with sources is a comment in ORC-21).
Owner: "huge sheets of scripts inside html are unreadable".

1. **Why not load the source modules as they are (option A).** Checked against the Orca 1.4.312 sources (`app.asar`):
   by default desktop opens the panel in an isolated frame `orca-plugin-frame://<key>/<entry>` and serves any file
   of the plugin folder (CSP `script-src 'self'`, relative `import`s are supported). But paired clients (phone,
   RPC `plugins.readPanelEntry`), the browser fallback and desktop with `ORCA_PLUGIN_ISOLATED_FRAMES=0` get **only
   the text of the entry** in a `srcdoc` frame with a meta CSP `default-src 'none'; script-src 'unsafe-inline'; style-src
   'unsafe-inline'` — external `<script src>`, `import`, `<link>` are blocked. The `entry` in the manifest is one for all
   clients, so it must be self-contained. `frame: "isolated"` exists only for a custom editor and disables it on the phone.
2. **Readability.** Each source in the built page is a block under the banner `/* ==== panel/<file> ==== */` (CSS — in the
   `STYLES` order, then `i18n.js`, then `MODULES`), the body — as in the source (only `import`/`export` are stripped);
   translation catalogs — JSON with indentation. To edit — the source at the path from the banner, then `node tools/build.mjs`.
3. ~~**The build in commits.**~~ **Replaced (ORC-32, owner 2026-12-17): the build is in the release commit, not in `main`.**
   Installing by Git URL reads the commit's blobs (`git ls-tree`/`cat-file`) without a build step, so the pages are needed in
   the commit that gets the tag; and in every ticket commit they gave diffs of thousands of lines and conflicts.
   Now `panel/sidebar.html` and `panel/tab-built.html` are in `.gitignore`, `main` does not contain them (`.gitattributes`
   has no `linguist-generated` for them). The release commit is made by one function (`makeBundleCommit` in `tools/release.mjs`):
   detached HEAD → `node tools/build.mjs` → `git add -f` of the two pages → the commit `release: bundle vX.Y.Z`, and it checks that both
   pages are in the commit. **Since ORC-57 the tag is made by CI, not locally:** `node tools/release.mjs --git` makes only the version
   commit (`release: vX.Y.Z`, on the branch) and a trial release commit for the preflight (`orca plugin validate .` and
   `orca plugin release-entry .` pass; the commit is discarded, no tag); after the push of `main`, `release.yml` (`tools/release-ci.mjs`)
   makes the same commit on a detached HEAD on top of the pushed commit, tags it `vX.Y.Z` and pushes the tag — ADR 0002 "Publication".
   The release commit is a dead end (its parent is the version commit, it has no descendants), reachable only by the tag. Installation:
   `orca plugin install <owner/repo>` from the tag; from `main` it will not work — there are no entry files in the commit.
4. ~~**Freshness — in the gate.**~~ **Replaced:** there is no `--check` mode and no `staleOutputs` (there is nothing to compare against).
   `bun run check` and `bun run format` start with `node tools/build.mjs` — the build is recreated, `orca plugin
   validate` sees fresh pages. After a build the files are always in the working tree; after clone/merge/`switch`
   rebuild manually (in the owner's dev slot — otherwise the panel is empty).

## Note (ORC-23): partially superseded by [0014-kit.md](0014-kit.md)

Date: 2026-12-17. **The view migration is complete (ORC-31, epic ORC-26): the replacements below are final** — there are no untranslated
views, all screens and new ones follow ADR 0014.

- **Item 3 (router) — stays in force.** `core/router.js`, the route `{ name, params }`, the "Back" stack, `go/back/replace/update` do not
  change. Replaced: rendering is done not by `render()` from `shell.js` but by the layout (`router.mount(() => layout.show(...))`, the screen is
  in an `Outlet`); `state.backScroll` and the filters/selection from `iss` move to the `list` store (ADR 0014 items 4, 6).
- **Item 4 (concatenation) — stays in force with an addition.** `MODULES`, one scope for the panel modules, stripping of
  `import`/`export`, an error on a duplicate and an import outside the list — as before. Added: before `i18n.js` come the vendors
  (`VENDORS`, each with its own scope) and the kit (`KIT`, scope `__kit`); the names from the kit imported by the panel get into
  its scope by a single destructuring (ADR 0014 item 7).
- **Item 5 (cycles between screens are allowed) — finally replaced.** Data flows through the query-core cache and stores,
  transitions — through the router; views do not redraw each other, the panel import graph has no cycles — the "panel import
  graph" test in `tests/build.test.mjs` (ORC-31); searching for nodes across the document in `views/`/`layouts/` — `tests/views-scope.test.mjs`.
- **Item 6 (the new-screen rule) — replaced.** A new screen = `class … extends Component` in `views/` + a route in
  `ROUTES` + registration in the layout + a row in `MODULES` (ADR 0014, "Consequences"); `views` in `shell.js` goes away
  together with moving the tab to slots.
- **Item 2 (structure) — stays in force**, except `core/state.js` (removed in ORC-31: the worker version is the `ping` request, the rest — the stores
  `list`/`card`/`conn`/`notify` and the query-core cache); added `core/queries.js` (query-core keys), `core/conn.js`
  (the current connection) and `views/notice.js` (a message screen). The ORC-16/17/21 addenda (styles, layers, banners, the build in commits) stay in force.
