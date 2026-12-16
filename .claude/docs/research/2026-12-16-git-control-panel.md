# Исследование: панель Git Control (эталон для UI Sentry-плагина)

Дата: 2026-12-16. Источник: `/tmp/orca-git-ext-src/repo` (SatangBudsai/orca-git-extension
v0.17.1), номера строк — по `panel/app.js` и `panel/style.css` этого снапшота.
Вопрос: как устроена панель эталона (транспорт, сайдбар vs таб, рендер, тема, тесты,
сборка) и что из этого переносить в Orca Sentry.

## Краткий ответ

Панель — один `panel/app.js` (plain JS, без зависимостей), общий для сайдбара
(`index.html`) и таба (`tab.html`); отличие — константа
`IN_TAB = hasOrca && !!window.orca.document`. Транспорт — одна функция `request()` поверх
`orca.plugin.request` с fallback на `host.call('plugin.request')` и склейкой `__parts`.
Рендер — `h()`-хелпер над `createElement` + `textContent` (экранирование не нужно),
`innerHTML` только для статических SVG-иконок и собственного markdown. Тема — три
`--orca-*` переменные → производные `color-mix`, светлый режим по яркости фона через
`html.light`. Тесты — самописные PASS/FAIL-скрипты + puppeteer-core e2e с замоканным
`window.orca`.

## 1. Транспорт (`app.js:177-203`)

`request(name, input, timeoutMs = 30000)`:
- `if (!hasOrca) throw` — вне Orca запросов нет.
- `input = JSON.parse(JSON.stringify(input ?? {}))` — убирает `undefined` (Orca отклоняет
  как invalid input). Воркер делает то же с ответом.
- `send`: `window.orca.plugin?.request(name, input, { timeoutMs })`, иначе
  `host.call('plugin.request', { name, input, timeoutMs }).output`.
- Склейка: `out.__parts → { id, count }`, `text = out.part`, цикл
  `send('answer.part', { id, index })` для 1..count-1, `JSON.parse(text)`.
- Ошибки: `e.code` в панели **не** разбирается — только `/changed or is no longer
  approved/i` в `e.message` → баннер «плагин обновлён — Reload». Остальное — `toast(msg,
  'error')` в `run()`.
- Таймауты: 30 с дефолт, 120 с для сетевых операций, точечно 3/10/20 с.
- Очереди/дедупликации запросов нет; есть дедуп рефреша: `refreshAll` — `refreshing`
  promise + один отложенный повтор (`pendingRefresh`), гонки по смене контекста решаются
  проверкой `if (repo !== state.repo) return` после `await`.

События воркера: `window.orca.plugin?.on?.('ui.show'|'reviews.changed', …)`; воркер шлёт
`orca.panels.post`. Push дублируется pull-механизмом (`ui.pending` на старте и через
800 мс); для скрытой панели событие откладывается в `queuedUi` и применяется при показе.
Orca-события: `window.orca.on('workspace.changed', …)` + страховочные `setInterval`
(«событие может не прийти»).

## 2. Сайдбар vs таб

- `IN_TAB` (`app.js:179`). `index.html` — `body.side-panel`; `tab.html` — `body.wide` с
  `aside#side` и `.wide-main`. Один `app.js` подключён к обоим.
- Ветвления: набор табов, `renderSide()` только в табе, кнопка «открыть в табе» только в
  сайдбаре → `request('tab.open', …)`, `body.compact` при `innerWidth <= 820` в табе
  (узкий таб вёрстается как сайдбар, `style.css:1338`). Grid `.wide-body`
  `var(--side-w,260px) 1fr`, `@media (max-width:820px)` — `#side` становится drawer'ом.
- Документ таба: `window.orca.document.get()` → `JSON.parse(doc.content.text)` — таб
  привязан к контексту из файла и **не** следует фокусу.
- Видимость: `visibilitychange` + `ResizeObserver` (скрытый таб схлопывается до 0×0) +
  `pagehide`; `isShown()` = visible && innerWidth>0 && innerHeight>0.

## 3. Структура UI-кода

- `h(tag, props, ...children)` (`12-26`): `class`, объект `style`, `on*` → listener,
  свойство если `k in el`, иначе атрибут; дети — `Node` или text node, `null/false`
  пропускаются, массивы flat. `clear(el)` = `replaceChildren()`.
- `innerHTML` только: `icon()` для статического `ICONS`, SVG-граф, markdown с локальным
  `esc` `[&<>"']`.
- Роутинг: `state.tab` + таблица `views = { changes: viewChanges, … }`; каждая вьюха —
  async-функция, возвращающая `div.view`; `renderSeq` защищает от «устаревшая вьюха
  приземлилась поверх новой»; `data-editing` — форма с фокусом не перерисовывается фоновым
  рефрешем; skeleton-строки при первом рендере.
- `toast(msg, kind='ok'|'error', ms, action)` — `div.toast` в `#toasts`, 2.6 с / 9 с для
  error, опциональная кнопка-действие.
- `renderBanner()` — состояние/предупреждение над контентом.
- `dialog({ title, message, fields, ok, danger, cancel, stack })` → Promise значений или
  `null`; поля text/textarea/select/check + `suggestions`. `confirmBox()` → boolean.
  Инфраструктура: `closeOverlays(sel)` зовёт `el.dispose`, `isTopOverlay` для Esc.
  z-index лестница: backdrop 44 < drawer 45 < overlay 55 < stacked 56 < menu 57 < toast 60.
- `menu(anchor, items)`: items `{label, icon, onClick, danger, disabled, hint, badge,
  items}` | `'-'` | `{header}`; anchor — элемент или `{x,y}` (ПКМ); клавиатура ↑↓→← Esc.
- Своя зум-система CSS `zoom` и свои тултипы — для Sentry лишнее.

## 4. Тема (`style.css:9-79`, `app.js:9230-9243`)

- `--bg: var(--orca-background, #111216)`, `--fg: var(--orca-foreground, #e6e7ea)`,
  `--danger: var(--orca-destructive, …)`. Поверхности — `color-mix(in srgb, var(--fg) N%,
  var(--bg))`: `--raised` 3.5%, `--card` 6%, `--card-hi` 10%, `--line` 10%, `--line-hi`
  18%; текст `--t1/--t2/--t3` = 92/62/42%. `html:not(.light)` смягчает тёмную тему,
  `html.light` переопределяет акценты + `color-scheme: light`. Шрифт `12.5px/1.45
  system-ui`, `--mono: ui-monospace, 'Cascadia Code', 'SF Mono', Menlo, Consolas`.
- `syncTheme()`: скрытый probe-div с `background: var(--orca-background, var(--bg))` →
  `getComputedStyle` → относительная яркость (sRGB linearize) →
  `html.classList.toggle('light', lum > 0.4)`; пропуск при alpha 0. Подписки:
  `MutationObserver` на `<html>` (style/data-theme) и `<head>` (Orca может переписать
  `<style>`), `matchMedia('(prefers-color-scheme: light)')`.

## 5. Состояние и настройки

- Панель **не** трогает `orca.storage`/`settings` напрямую. UI-состояние — `localStorage`
  с префиксом (`store.get/set`): текущий таб, плотность, кэши снапшотов.
- `settings`/`storage` читает только воркер через `host.call`; `onDidChange` не
  используется нигде — реакция на изменения через перечитывание при следующем действии.

## 6. Тесты (`tests/`)

Отдельный `package.json` с единственной dev-зависимостью `puppeteer-core`. Раннера нет:
каждый файл — скрипт с `ok(cond, name)` → PASS/FAIL и exit code. Два уровня:
- **Воркер без браузера**: импорт `worker/main.mjs`, вызов `default(fakeOrca)`, где
  `fakeOrca = { panels: { handle: (n,f) => handlers[n]=f, post(){} }, host: { has: () =>
  false, call: async () => ({}) }, commands, events, log }`; тест зовёт `handlers.X(...)`.
- **E2E страницы**: тот же воркер в Node с мок-хостом, headless Chrome;
  `page.exposeFunction('__orcaRequest', …)` проксирует в `handlers[name]`, ошибки
  сериализуются `{ error, code }`; `evaluateOnNewDocument` ставит `window.orca =
  Object.freeze({ api, plugin: { request }, document: { get, onDidChange }, host: { has,
  call }, on })`; файлы панели отдаются через `setRequestInterception` с фейкового хоста
  `http://gitx.test/`; ошибки консоли собираются.

## 7. Сборка (`tools/build.mjs`, 42 строки)

Читает `style.css`, `app.js`, локали; CSS: `</style` → `<\/style`; JS: `</script` →
`<\/script`; в `tab.html`/`index.html` строго ожидаются `<link rel="stylesheet"
href="style.css" />` и `<script type="module" src="app.js"></script>` (падает иначе) — они
заменяются inline-блоками, в `<head>` добавляется комментарий «Generated… Do not edit».
Выход закоммичен и указан в манифесте как `entry`. Исходные HTML остаются для dev/e2e.

## 8. Что перенимать / что лишнее для Sentry

**Один-в-один**: `request()` целиком (guard, JSON-нормализация, fallback, `__parts`,
детект «plugin updated»); `IN_TAB` + один `app.js` на два HTML; чтение контекста из
`document.get()`; `isShown()`; `queuedUi`; `h()/clear`, `toast`, `dialog/confirmBox`,
`menu` (без подменю), z-index лестница; CSS-токены → `color-mix` и `syncTheme` с тремя
подписками; `refreshAll` с одним отложенным повтором и проверкой «контекст сменился после
await» (для Sentry — подключение/проект/issue вместо repo); build.mjs без локалей;
тест-схема «воркер как модуль + fake orca + puppeteer».

**Лишнее**: зум и свои тултипы; i18n; `followFocus`/pin репозитория; snapshot-кэш табов и
`liveSlot`; `graph.visible`-репорт; `ui.pending` pull-дубль (достаточно `plugin.on` + один
запрос состояния на старте); markdown через innerHTML; fake-CLI стабы — вместо них мок
`fetch` к Sentry API.

**Не найдено**: обработка `e.code` в панели; `storage`/`settings.onDidChange`; node:test.
