# Research: testing Orca plugins (the `orca/testing` kit, the CLI, the reference)

Date: 2026-12-16. Sources: `/Applications/Orca.app/Contents/Resources/plugins/types/orca-testing.d.ts`,
the kit runtime and CLI in the bundle `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/`
(`out/cli/plugins/authoring/*`, `out/cli/specs/plugin*.js`,
`resources/plugins/declarative/orca-test-*.mjs`), the Git Control tests
`/tmp/orca-git-ext-src/repo/tests/`. The CLI reference is taken from the bundle sources, not from
running commands (the researcher's hook forbids `orca plugin …`).
Question: what to test the worker and the HTML panel with, without dependencies; what `orca plugin
test/check/shot/dev request` provide.

## Short answer

Orca ships the test kit `orca/testing`: `mountWorker` — a real `activate(orca)` on top of
a mock host with capability/parameter checks; `mount` — only for `ui: components`.
`orca plugin test` is `node --test` with Orca's loader via `--import`, files `*.test.{js,mjs,ts,tsx}`
recursively across the folder. For an HTML panel the kit gives nothing (neither rendering nor a static
check — that exists only for `customEditors`). The reference tests HTML via
puppeteer-core, the worker — with a hand-made fake `orca` + a fake HTTP server on `node:http`.
Recommendation: `node:test` + pure worker modules + `activate()` with a hand-made fake `orca`
(+ one file on `mountWorker` as a contract check) + a fake Sentry on `node:http`;
move the panel logic into DOM-independent modules; visuals — `orca plugin shot`/`dev inspect`.

## 1. `orca-testing.d.ts`

- `mockHost(options)` (lines 60–99): `capabilities` (by default — from `orca-plugin.json`),
  `results` (the response of any host method: a value or a function of params, may throw
  `hostError(code)`), `requests` (a worker stand-in for panel tests), initial
  `storage`/`settings`/`secrets`. Returns `calls`, `refusals` (`capability_denied |
  not_permitted | invalid_params | unknown_method`), `callsOf(method)`,
  `respond(method, result)`, `data()` → current storage/settings/secrets.
- `mountWorker(module, { host, events, commands, hooks })` (247–308): calls
  `module.default(orca)`. `TestWorker`: `logs`, `posts` (`{event, payload, panel?}`),
  `refusals`, `request(name, input, { panel })` (no handler — reject `unknown_method`),
  `emit(event, payload)` (checked against the schema and `contributes.events`), `command(id, args)`,
  `deactivate()`.
- Mock host defaults (`orca-testing.mjs`): a Map for `storage.*`, `settings.*`,
  `secrets.get/set/delete`; `secrets.protection` → `{status:"os-keyring"}`;
  `notifications.show` → `{delivered:true}`; `shell.openExternal` → `{opened:true}`;
  `workspace.readContext` → `null`; other mutations → `{ok:true}`; a method without a default and
  without `results` → `unavailable`. Params/results are checked by the same zod schemas
  as in Orca.
- **Important**: `worker.request` returns the handler's raw result — **there is no check
  for "≤ 1 MiB" and "JSON only"**; `panels.post` checks only the event name. Tests check
  these invariants themselves: `JSON.parse(JSON.stringify(x))` and
  `Buffer.byteLength(JSON.stringify(x)) <= 960*1024`.
- `mount(...)` (151–244) — components panels only. `mockEditorHost(file, options)`
  (101–147) — the document API for a custom editor in Node, "answers only document calls"
  (does not answer `plugin.request`/`host.call`).
- Re-exports `test/describe/beforeEach/afterEach/assert` from `node:test`/`node:assert/strict`.
- `defineCheck` in `<entry>.check.ts` — `orca plugin check` scenarios, components only.

## 2. `orca plugin test` and `orca plugin check`

- Search: recursive, `/\.test\.(?:tsx?|mts|jsx?|mjs)$/i`, skipping `node_modules .orca
  .git dist out coverage` and dot-folders. The manifest takes no part.
- Runner: vitest if present in `node_modules`, otherwise `node --enable-source-maps --import
  file://…/orca-test-register.mjs --test <files>` with `cwd=<dir>`,
  `ORCA_PLUGIN_TEST_ROOT=<dir>`. Node from PATH if ≥ 20.6, otherwise the built-in one. The Orca
  app is not needed.
- Loader (`orca-test-hooks.mjs`): `orca`, `orca/jsx-runtime`, `orca/testing` →
  the bundle's `.mjs`; ts is transpiled (sucrase); bare npm imports in the plugin's non-test files
  are rejected ("plugins load without a bundler…"); `*.test.*` are not restricted.
- A bare `node --test` works if the tests do not import `orca/testing`. If
  they do — `node --import "file:///Applications/Orca.app/Contents/Resources/app.asar.unpacked/resources/plugins/declarative/orca-test-register.mjs" --test tests/*.test.mjs`
  from the plugin root.
- `orca plugin check`: validate → render of `ui: components` only → a static check of
  every `customEditors[].entry` (`<script>` inline/`src`/importmap; codes
  `editor_syntax`, `editor_import`, `editor_missing_file`, `editor_too_large`,
  warning `editor_eval`). Exit: 0 ok, 1 panel/editor failed, 2 manifest
  invalid. **check does not touch an HTML panel `ui: html`** — only `validate` for it.
  For our tab (a custom editor) there will be a static HTML check.

## 3. The template `orca plugin create --template worker-panel`

(`plugin-worker-panel-template.js`) `orca-plugin.json` (`execution: trusted-worker`,
`pluginApi: 1`, `main: src/worker.ts`, panel `ui: components`, `capabilities:
[storage:own]`), `src/protocol.ts` (module augmentation `declare module 'orca' { interface
PluginRequests {...}; interface PluginPanelEvents {...} }`), `src/worker.ts`,
`src/panel.tsx`, `src/*.test.*`, `src/panel.check.ts`, `tsconfig.json`. Tests next to
the sources. The worker-test pattern: `mockHost({ storage: {...} })` → `mountWorker(main, {
host })` → `worker.request(...)`, `worker.posts`, `host.data().storage`,
`worker.refusals === []`, `worker.deactivate()`. Applicable in full to plain JS;
replace `protocol.ts` with shared constants of request names (for example
`shared/protocol.mjs`, inlined into the HTML by the build).

## 4. Git Control tests (`tests/`, 28 files)

- The runner is hand-made: `ok(cond, name)` → PASS/FAIL, `process.exit(fails ? 1 : 0)`;
  the only devDependency is `puppeteer-core`.
- The fake `orca` is a literal: `{ panels: { handle: (n,f)=>(handlers[n]=f), post(){} }, host:
  { has:()=>false, call: async()=>({}) }, commands:{register(){}}, events:{on(){}},
  log(){} }`; `(await import(worker)).default(orca)`; `handlers[name](input)`. In
  `notify.mjs:62–75` `host.call` branches by method (`statusBar.update` emulating
  the 256 tooltip limit, `notifications.show` into an array, `workspace.list` throws the first time,
  `settings.get`).
- Network: **a fake HTTP server on `node:http`** at `127.0.0.1:0`, the base URL via env;
  the server logs requests, checks headers, can do 401, a "hanging" response, rate limit.
- Chunking (`worker-ops.mjs:141–150`): a large response → `first.__parts.count > 1`,
  `JSON.stringify(first).length < 960*1024`, reading the rest with `handlers['answer.part']({id,
  index})`, parts are deleted after being read.
- The HTML panel: `e2e.mjs` — the worker in the same process, headless Chrome via
  puppeteer-core, `setRequestInterception` from a fake host, `exposeFunction` →
  `handlers[name]`, `evaluateOnNewDocument` sets `window.orca`. The only way
  the reference tests HTML — with an external dependency.

## 5. Debugging (CLI)

- `orca plugin dev request <dir|key> <name> [--data <json>] [--panel <id>] [--timeout-ms]
  [--json]` — a handler through the same bridge as `plugin.request`; without `--data` input =
  null; timeout default 30000, max 120000; an error → `plugin_request_failed` +
  `requestCode`. Dev plugins only.
- `orca plugin dev emit <dir|key> <event> [--data]` — an event to the worker (if it is in
  `contributes.events`) and to the panels; refused if nobody is listening.
- `orca plugin dev inspect <key>` — DevTools on each frame, desktop only. Console errors
  and frame exceptions land in `plugin logs` even without it.
- `orca plugin logs <key>` — the last worker lines (`orca.log`, stdout/stderr) +
  activation errors + frame errors. `orca plugin dev watch <dir> [--check] [--shot
  <dir> [--shot-panel <id>]]` — a log stream with levels, reloads; `--check` after every
  reload; `--shot` a PNG after every reload.
- `orca plugin shot <key|dir> [--panel <id> | --editor <file> | --status-bar | --window]
  [--theme light|dark] [--width] [--height] [--out] [--json]` — a PNG from a hidden window;
  for html it waits for the load; html panels **reject** `--act`; `--json` → `{ path, width,
  height, theme, settled, errors }`. `orca plugin open <key> [--panel|--editor <file>]`.

## 6. Recommendation for the Sentry plugin

Principle: `node:test`/`node:assert/strict`, no dependencies, `tests/*.test.mjs` —
both launches work: `node --test 'tests/**/*.test.mjs'` and `orca plugin test .`.

1. **Pure worker modules** with unit tests: `worker/sentry-api.mjs` (URL/parameters,
   parsing `Link` → `{ next: { cursor, results } }`, 429/`Retry-After`),
   `worker/trim-event.mjs` (event trimming: exception/stacktrace/breadcrumbs/request/
   message, frames without `vars`), `worker/chunk.mjs` (`__parts` + `answer.part`,
   `MAX_ANSWER = 960*1024`). For handler responses — the plain-JSON and ≤ 960 KiB invariants.
2. **A test of `activate()`**: the basis is a hand-made fake `orca` modeled on Git Control (a `handlers`
   Map, `host.call` by method, `log` into an array) — a bare `node --test`. An option — one file
   on `orca/testing` (`mockHost` + `mountWorker`, `worker.refusals.length === 0` catches
   `capability_denied`/`invalid_params`), run via `orca plugin test .`.
3. **Network**: a fake Sentry on `node:http` (`listen(0, '127.0.0.1')`), the connection's host
   points at it; serves `Link`, 401/403, 429 with `Retry-After`, logs
   `Authorization`, checks `PUT …/issues/?id=…` (the id is always passed).
4. **Panel**: there is no DOM-less autotest (the kit does not render html, `check` does not check it, `shot
   --act` refuses). Move the panel logic into pure ESM modules without `document` at the top
   level (list state, issue formatting, `__parts` stitching, theme brightness) and
   test them in Node; `tools/build.mjs` inlines them. The visual loop — `orca plugin
   dev watch . --check --shot`, `orca plugin shot`, `dev request`, `dev inspect`.
   puppeteer-core — not for the MVP (a new dependency requires the owner's approval).
5. **Static checks**: `orca plugin validate .` and `orca plugin check .` in the gate — check will give
   syntax/imports/`eval` for the tab's HTML (a custom editor).

## Key files

- `plugins/types/orca-testing.d.ts` (mockHost 60–99, mockEditorHost 101–147, mount
  151–244, mountWorker 247–308)
- `out/cli/plugins/authoring/plugin-test-runner.js` (pattern :16, skip :18, node args
  :111–118), `plugin-worker-panel-template.js`, `plugin-panel-check.js:86`,
  `plugin-editor-check.js`
- `out/cli/specs/plugin.js`, `specs/plugin-dev-request.js`, `specs/plugin-view.js`
- `resources/plugins/declarative/orca-test-register.mjs`, `orca-test-hooks.mjs`,
  `orca-testing.mjs`
- Git Control: `tests/worker-api.mjs` (:40–136 fake API, :168–172 fake orca),
  `worker-ops.mjs:141–150`, `notify.mjs:62–75`, `e2e.mjs:47–116`
