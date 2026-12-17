# 0011 — Панель: модули в исходниках, роутер экранов на своём state

Дата: 2026-12-17. Решил: воркер ORC-13 (вариант B из ресёрча ORC-12 — решение владельца 2026-12-17; разбиение
модулей — на усмотрение воркера в рамках тикета).

## Контекст

`panel/app.js` вырос до ~2470 строк: навигация по нему требовала чтения кусками, а тикеты ORC-5/7/8 конфликтовали в
одном файле. Таб (ORC-6) и следующие экраны (ORC-12) удвоили бы объём. Ограничения: web-клиент Orca грузит фрейм
одним sandboxed-документом (pitfalls), бандлеров и npm-пакетов нет (ADR 0003, guardrail 1), история браузера
(`location.hash`/`history`) во фрейме Orca не проверена.

## Решение

1. **Исходники — валидный ESM с явными `import`/`export`**; сборка по-прежнему один `<script type="module">`.
   Рефакторинг без изменения поведения: функции перенесены целиком, правились только обращения к навигации.
2. **Структура `panel/`:**
   - `i18n.js` — как было (его импортирует и воркер `notify.mjs`); в сборке идёт первым.
   - `core/` — слой без знания об экранах: `dom.js` (`$`/`h`/`append`/`clear`/`icon`), `errors.js` (`errText`/`errCode`),
     `overlays.js` (`toast`/`dialog`/`confirmBox`/`menu`), `transport.js` (`REQ`, `request` с частями ответа,
     баннер «плагин обновлён»), `external.js` (`openInSentry`), `theme.js`, `router.js`, `state.js` (общее состояние:
     `state`, `iss`, `card`, `notif`), `format.js` (время, числа, sparkline), `scopes.js` (`can()`, карта scopes).
   - `views/` — по экрану: `connections.js`, `issues.js` (список и тулбар), `notify-bar.js` (ORC-8), `issue.js`
     (карточка: загрузка, шапка, навигация по событиям), `issue-sections.js` (секции события: стектрейс, теги,
     breadcrumbs, request, context), `actions.js` (действия ORC-7: оптимизм, меню, Assign).
   - `shell.js` — шапка и `render()` (реестр `views`); `app.js` — вход: тема, подписки на события воркера, старт.
   Модуль ≤ ~700 строк, одна ответственность; `core/` не импортирует `views/`.
3. **Роутер (`core/router.js`, без DOM и импортов — его берут тесты в Node).** Маршрут — `{ name, params }`;
   строка `issues` | `connections` | `issue/<id>?event=<eid>` (`routeToString`/`parseRoute`, неизвестное или битое →
   `issues`). Текущий маршрут и стек «Назад» (≤ 50) живут в объекте `router` (`router.current`, `router.stack`), не в
   `location`/`history`. API: `go(route)` — в стек и отрисовка; `back(fallback)` — из стека; `replace(route)` —
   перенаправление из вьюхи без стека и отрисовки (раньше `state.view = …` внутри вьюхи); `update(params)` — правка
   params текущего маршрута без отрисовки (смена события в карточке — раньше `state.eventId = …`). Рисует функция,
   зарегистрированная `router.mount(render)` в `app.js`: так вьюхи зовут `router.render()`, не импортируя `shell.js`.
   `state.view`/`issueId`/`eventId` удалены: экран — `router.current.name`, issue — `params.id`, событие — `params.event`.
   Прокрутка списка для «Назад» из карточки — `state.backScroll`, фильтры/«Ещё»-страницы/выделение — в `iss`
   (как в ADR 0008).
4. **Как build склеивает (`tools/build.mjs`).** `MODULES` — явный упорядоченный список (зависимости раньше
   зависимых, `app.js` последним). `bundleModules` срезает `import` и `export` (все модули — одна область
   видимости) и **падает** на дубле имени верхнего уровня или импорте модуля вне списка; затем плейсхолдеры
   `/*@protocol*/` (в `core/transport.js`) и `/*@catalogs*/` (в `i18n.js`) подставляются как раньше. Повторный
   build идемпотентен (`tests/build.test.mjs`).
5. **Циклы между экранами допустимы** (`issues` ↔ `actions` ↔ `issue`: строка списка зовёт меню, действие
   перерисовывает строку) — только между function-объявлениями. Код верхнего уровня модуля не обращается к чужим
   `const` при вычислении; порядок `MODULES` это гарантирует, тест выполняет собранный код до старта (нет TDZ).
6. **Правило: новый экран = новый модуль в `views/` + маршрут в `ROUTES` (`core/router.js`) + строка в `views`
   (`shell.js`) + строка в `MODULES`.** Новый общий кусок — `core/`. Модуль без строки в `MODULES` тест отклоняет.
7. Тесты: `tests/router.test.mjs` (разбор/сборка, неизвестный → `issues`, стек), `tests/build.test.mjs` (список
   модулей, лимит 700 строк, дубли, импорт всех модулей в Node без DOM), `tests/i18n.test.mjs` (кириллица и ключи
   `t()` — по всем модулям из `MODULES`).

## Последствия

- Таб (ORC-6) добавляет маршрут из файла-маркера и `layout`-модуль; заготовка `_IN_TAB` в `core/transport.js` как была.
- Подпись `SCOPE_MAP` в `worker/connections.mjs` («синхронно с … panel/app.js») теперь про `panel/core/scopes.js`.
- Источники `index.html` содержат один тег `<script type="module" src="app.js">` — `i18n.js` подключается импортом.
