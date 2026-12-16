# Исследование: тестирование плагинов Orca (кит `orca/testing`, CLI, эталон)

Дата: 2026-12-16. Источники: `/Applications/Orca.app/Contents/Resources/plugins/types/orca-testing.d.ts`,
рантайм кита и CLI в бандле `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/`
(`out/cli/plugins/authoring/*`, `out/cli/specs/plugin*.js`,
`resources/plugins/declarative/orca-test-*.mjs`), тесты Git Control
`/tmp/orca-git-ext-src/repo/tests/`. CLI-справка взята из исходников бандла, а не из
запуска команд (хук исследователя запрещает `orca plugin …`).
Вопрос: чем тестировать воркер и HTML-панель без зависимостей; что дают `orca plugin
test/check/shot/dev request`.

## Краткий ответ

Orca поставляет тест-кит `orca/testing`: `mountWorker` — реальный `activate(orca)` поверх
мок-хоста с проверкой capabilities/параметров; `mount` — только для `ui: components`.
`orca plugin test` — это `node --test` с `--import` загрузчика Orca, файлы `*.test.{js,mjs,ts,tsx}`
рекурсивно по папке. Для HTML-панели кит ничего не даёт (ни рендера, ни статической
проверки — она есть только для `customEditors`). Эталон тестирует HTML через
puppeteer-core, воркер — ручным фейком `orca` + фейковым HTTP-сервером `node:http`.
Рекомендация: `node:test` + чистые модули воркера + `activate()` с ручным фейком `orca`
(+ один файл на `mountWorker` как проверка контракта) + фейковый Sentry на `node:http`;
логику панели выносить в DOM-независимые модули; визуал — `orca plugin shot`/`dev inspect`.

## 1. `orca-testing.d.ts`

- `mockHost(options)` (стр. 60–99): `capabilities` (по умолчанию — из `orca-plugin.json`),
  `results` (ответ любого host-метода: значение или функция от params, может бросать
  `hostError(code)`), `requests` (стенд-ин воркера для тестов панели), начальные
  `storage`/`settings`/`secrets`. Возвращает `calls`, `refusals` (`capability_denied |
  not_permitted | invalid_params | unknown_method`), `callsOf(method)`,
  `respond(method, result)`, `data()` → текущие storage/settings/secrets.
- `mountWorker(module, { host, events, commands, hooks })` (247–308): зовёт
  `module.default(orca)`. `TestWorker`: `logs`, `posts` (`{event, payload, panel?}`),
  `refusals`, `request(name, input, { panel })` (нет хендлера — reject `unknown_method`),
  `emit(event, payload)` (проверка по схеме и `contributes.events`), `command(id, args)`,
  `deactivate()`.
- Дефолты мок-хоста (`orca-testing.mjs`): Map для `storage.*`, `settings.*`,
  `secrets.get/set/delete`; `secrets.protection` → `{status:"os-keyring"}`;
  `notifications.show` → `{delivered:true}`; `shell.openExternal` → `{opened:true}`;
  `workspace.readContext` → `null`; прочие mutation → `{ok:true}`; метод без дефолта и
  без `results` → `unavailable`. Параметры/результаты проверяются теми же zod-схемами,
  что в Orca.
- **Важно**: `worker.request` возвращает сырой результат хендлера — **нет проверки
  «≤ 1 MiB» и «только JSON»**; `panels.post` проверяет только имя события. Эти инварианты
  тесты проверяют сами: `JSON.parse(JSON.stringify(x))` и
  `Buffer.byteLength(JSON.stringify(x)) <= 960*1024`.
- `mount(...)` (151–244) — только components-панели. `mockEditorHost(file, options)`
  (101–147) — document-API для custom editor в Node, «answers only document calls»
  (`plugin.request`/`host.call` не отвечает).
- Реэкспорт `test/describe/beforeEach/afterEach/assert` из `node:test`/`node:assert/strict`.
- `defineCheck` в `<entry>.check.ts` — сценарии `orca plugin check`, только components.

## 2. `orca plugin test` и `orca plugin check`

- Поиск: рекурсивно, `/\.test\.(?:tsx?|mts|jsx?|mjs)$/i`, пропуск `node_modules .orca
  .git dist out coverage` и dot-папок. Манифест не участвует.
- Раннер: vitest если есть в `node_modules`, иначе `node --enable-source-maps --import
  file://…/orca-test-register.mjs --test <files>` с `cwd=<dir>`,
  `ORCA_PLUGIN_TEST_ROOT=<dir>`. Node с PATH если ≥ 20.6, иначе встроенный. Приложение
  Orca не нужно.
- Загрузчик (`orca-test-hooks.mjs`): `orca`, `orca/jsx-runtime`, `orca/testing` →
  `.mjs` бандла; ts транспилируется (sucrase); бареимпорты npm в не-тестовых файлах
  плагина отклоняются («plugins load without a bundler…»); `*.test.*` не ограничены.
- Голый `node --test` работает, если тесты не импортируют `orca/testing`. Если
  импортируют — `node --import "file:///Applications/Orca.app/Contents/Resources/app.asar.unpacked/resources/plugins/declarative/orca-test-register.mjs" --test tests/*.test.mjs`
  из корня плагина.
- `orca plugin check`: validate → рендер только `ui: components` → статическая проверка
  каждого `customEditors[].entry` (`<script>` inline/`src`/importmap; коды
  `editor_syntax`, `editor_import`, `editor_missing_file`, `editor_too_large`,
  предупреждение `editor_eval`). Выход: 0 ok, 1 panel/editor failed, 2 манифест
  невалиден. **HTML-панель `ui: html` check не трогает** — для неё только `validate`.
  Для нашего таба (custom editor) статическая проверка HTML будет.

## 3. Шаблон `orca plugin create --template worker-panel`

(`plugin-worker-panel-template.js`) `orca-plugin.json` (`execution: trusted-worker`,
`pluginApi: 1`, `main: src/worker.ts`, панель `ui: components`, `capabilities:
[storage:own]`), `src/protocol.ts` (module augmentation `declare module 'orca' { interface
PluginRequests {...}; interface PluginPanelEvents {...} }`), `src/worker.ts`,
`src/panel.tsx`, `src/*.test.*`, `src/panel.check.ts`, `tsconfig.json`. Тесты рядом с
исходниками. Паттерн worker-теста: `mockHost({ storage: {...} })` → `mountWorker(main, {
host })` → `worker.request(...)`, `worker.posts`, `host.data().storage`,
`worker.refusals === []`, `worker.deactivate()`. На plain JS применим целиком;
`protocol.ts` заменить общими константами имён запросов (например
`shared/protocol.mjs`, инлайнится в HTML build'ом).

## 4. Тесты Git Control (`tests/`, 28 файлов)

- Раннер самописный: `ok(cond, name)` → PASS/FAIL, `process.exit(fails ? 1 : 0)`;
  единственная devDependency `puppeteer-core`.
- Фейк `orca` — литерал: `{ panels: { handle: (n,f)=>(handlers[n]=f), post(){} }, host:
  { has:()=>false, call: async()=>({}) }, commands:{register(){}}, events:{on(){}},
  log(){} }`; `(await import(worker)).default(orca)`; `handlers[name](input)`. В
  `notify.mjs:62–75` `host.call` разветвлён по методам (`statusBar.update` с эмуляцией
  лимита tooltip 256, `notifications.show` в массив, `workspace.list` первый раз бросает,
  `settings.get`).
- Сеть: **фейковый HTTP-сервер `node:http`** на `127.0.0.1:0`, базовый URL через env;
  сервер логирует запросы, проверяет заголовки, умеет 401, «висящий» ответ, rate limit.
- Chunking (`worker-ops.mjs:141–150`): большой ответ → `first.__parts.count > 1`,
  `JSON.stringify(first).length < 960*1024`, дочитывание `handlers['answer.part']({id,
  index})`, после чтения части удалены.
- HTML-панель: `e2e.mjs` — воркер в том же процессе, headless Chrome через
  puppeteer-core, `setRequestInterception` с фейкового хоста, `exposeFunction` →
  `handlers[name]`, `evaluateOnNewDocument` ставит `window.orca`. Единственный способ,
  которым эталон тестирует HTML — с внешней зависимостью.

## 5. Отладка (CLI)

- `orca plugin dev request <dir|key> <name> [--data <json>] [--panel <id>] [--timeout-ms]
  [--json]` — хендлер через тот же мост, что `plugin.request`; без `--data` input =
  null; timeout default 30000, max 120000; ошибка → `plugin_request_failed` +
  `requestCode`. Только для dev-плагинов.
- `orca plugin dev emit <dir|key> <event> [--data]` — событие воркеру (если в
  `contributes.events`) и панелям; отказ, если никто не слушает.
- `orca plugin dev inspect <key>` — DevTools на каждый фрейм, desktop only. Ошибки
  консоли и исключения фреймов попадают в `plugin logs` и без него.
- `orca plugin logs <key>` — последние строки воркера (`orca.log`, stdout/stderr) +
  ошибки активации + ошибки фреймов. `orca plugin dev watch <dir> [--check] [--shot
  <dir> [--shot-panel <id>]]` — стрим логов с уровнем, reload'ы; `--check` после каждого
  reload; `--shot` PNG после каждого reload.
- `orca plugin shot <key|dir> [--panel <id> | --editor <file> | --status-bar | --window]
  [--theme light|dark] [--width] [--height] [--out] [--json]` — PNG из скрытого окна;
  для html ждёт загрузки; `--act` html-панели **отклоняют**; `--json` → `{ path, width,
  height, theme, settled, errors }`. `orca plugin open <key> [--panel|--editor <file>]`.

## 6. Рекомендация для Sentry-плагина

Принцип: `node:test`/`node:assert/strict`, без зависимостей, `tests/*.test.mjs` —
работают оба запуска: `node --test 'tests/**/*.test.mjs'` и `orca plugin test .`.

1. **Чистые модули воркера** с юнит-тестами: `worker/sentry-api.mjs` (URL/параметры,
   парсинг `Link` → `{ next: { cursor, results } }`, 429/`Retry-After`),
   `worker/trim-event.mjs` (урезание события: exception/stacktrace/breadcrumbs/request/
   message, кадры без `vars`), `worker/chunk.mjs` (`__parts` + `answer.part`,
   `MAX_ANSWER = 960*1024`). Для ответов хендлеров — инварианты plain-JSON и ≤ 960 KiB.
2. **Тест `activate()`**: основа — ручной фейк `orca` по образцу Git Control (`handlers`
   Map, `host.call` по методам, `log` в массив) — голый `node --test`. Опция — один файл
   на `orca/testing` (`mockHost` + `mountWorker`, `worker.refusals.length === 0` ловит
   `capability_denied`/`invalid_params`), запускаемый через `orca plugin test .`.
3. **Сеть**: фейковый Sentry на `node:http` (`listen(0, '127.0.0.1')`), host подключения
   указывает на него; отдаёт `Link`, 401/403, 429 с `Retry-After`, логирует
   `Authorization`, проверяет `PUT …/issues/?id=…` (id всегда передаётся).
4. **Панель**: автотеста без DOM нет (кит не рендерит html, `check` не проверяет, `shot
   --act` отказывает). Логику панели — в чистые ESM-модули без `document` на верхнем
   уровне (состояние списка, форматирование issue, склейка `__parts`, яркость темы) и
   тестировать в Node; `tools/build.mjs` инлайнит их. Визуальный контур — `orca plugin
   dev watch . --check --shot`, `orca plugin shot`, `dev request`, `dev inspect`.
   puppeteer-core — не для MVP (новая зависимость требует апрува владельца).
5. **Статика**: `orca plugin validate .` и `orca plugin check .` в гейте — check даст
   синтаксис/импорты/`eval` для HTML таба (custom editor).

## Ключевые файлы

- `plugins/types/orca-testing.d.ts` (mockHost 60–99, mockEditorHost 101–147, mount
  151–244, mountWorker 247–308)
- `out/cli/plugins/authoring/plugin-test-runner.js` (паттерн :16, skip :18, node args
  :111–118), `plugin-worker-panel-template.js`, `plugin-panel-check.js:86`,
  `plugin-editor-check.js`
- `out/cli/specs/plugin.js`, `specs/plugin-dev-request.js`, `specs/plugin-view.js`
- `resources/plugins/declarative/orca-test-register.mjs`, `orca-test-hooks.mjs`,
  `orca-testing.mjs`
- Git Control: `tests/worker-api.mjs` (:40–136 фейк API, :168–172 фейк orca),
  `worker-ops.mjs:141–150`, `notify.mjs:62–75`, `e2e.mjs:47–116`
