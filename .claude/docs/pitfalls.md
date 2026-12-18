# Подводные камни: Orca plugin API и Sentry API

Факты проверены по первоисточникам 2026-12-16 (Orca 1.4.311, host API 1.10; типы
`/Applications/Orca.app/Contents/Resources/plugins/types/*.d.ts`; схема манифеста
v2 `docs/schemas/plugins/orca-plugin.v2.schema.json` в репо stablyai/orca; код
Git Control v0.17.1; docs.sentry.io). Новый камень — отдельная строка в своём
разделе с датой; не переписывать чужие строки.

## Orca: воркер и панели

- **Ответ хендлера `panels.handle` ≤ 1 MiB UTF-8** — Orca отклоняет больший, и
  страница панели ломается. Git Control держит `MAX_ANSWER = 960 KiB`, большее режет
  на части: ответ `{ __parts: { id, count }, part }` + хендлер `answer.part`, панель
  склеивает. Событие Sentry со стектрейсом, vars и breadcrumbs может превысить —
  урезать в воркере (оставлять exception/stacktrace/breadcrumbs/request/message,
  кадры без `vars`) и держать разбиение как страховку.
- **Ответ — только plain JSON**: `undefined`/`NaN` в поле → Orca отклоняет весь ответ
  («answered with a non-JSON value»). Прогонять через `JSON.parse(JSON.stringify(x))`.
- **`panels.post` ≤ 256 KiB и ≤ 200 сообщений / 10 с** — события в панель, не данные.
- Ошибка с `code` из host error codes (`invalid_params`, `conflict`, `too_large`…)
  доходит до панели с этим кодом; любая другая — `action_failed`.
- Воркер с `statusBarItems` в манифесте **запускается при включении плагина и живёт
  постоянно** — так делается фоновый опрос (уведомления о новых issues). Без них
  воркер стартует по первому запросу и может быть остановлен.
- `secrets:own` → `secrets.get/set/delete` поверх OS keyring; `secrets.protection`
  отвечает `os-keyring | unavailable` (на unavailable `set` падает — показать
  пользователю, не падать молча). Токены — только сюда.
- `storage:own` — общий JSON-store воркера и панелей; `onDidChange` слышит записи друг
  друга.
- `orca.host.has(method)` — проверять перед методами новее минимальной
  `engines.orca`.
- Процессы из воркера (`node:child_process`) доступны — но для Sentry не нужны;
  `orca` CLI бинарь — `/Applications/Orca.app/Contents/Resources/bin/orca`.
- (2026-12-16, research/git-control-worker) `export function deactivate()` Orca ждёт до
  2 с; эталон его не имеет и таймеры не чистит — у нас `deactivate` обязателен
  (`clearInterval` поллеров). `statusBar.update` переотправлять раз в ~60 с даже без
  изменений: Orca может потерять элементы при перезагрузке окна. Tooltip ≤ 256 символов.
  При ошибке `/consent|not enabled/i` от host-метода — повтор через ~10 с (Orca
  перезапускает плагин).
- (2026-12-16) Паттерн «новое vs известное» для уведомлений: первый цикл только
  заполняет известные id без уведомлений; невидимые в ответе записи держать ~24 ч
  (временный сбой API не делает всё «новым»); настройку читать каждый цикл.
- (2026-12-16, research/orca-plugin-testing) Тест-кит `orca/testing` (`mockHost`,
  `mountWorker`) **не проверяет** лимит ответа 1 MiB и plain-JSON — инварианты
  `JSON.parse(JSON.stringify(x))` и `Buffer.byteLength(...) <= 960*1024` тесты проверяют
  сами. Тесты, импортирующие `orca/testing`, запускаются только через `orca plugin
  test .` (или `node --import …/orca-test-register.mjs`); остальные — голым `node --test`.
- (2026-12-16) `orca plugin check .` HTML-панель (`ui: html`) не проверяет вовсе; для
  `customEditors[].entry` (наш таб) делает статическую проверку `<script>` (синтаксис,
  импорты, размер, `eval`). `orca plugin shot --act` для html-панелей отклоняется —
  автотест HTML без DOM невозможен, логику панели выносить в DOM-независимые модули.
- (2026-12-17, ORC-8) Воркеру при опросе нужен язык для текста уведомления, а `window.orca.locale` есть только во фрейме:
  панель передаёт его хендлером `notify.locale` (ADR 0009), воркер рендерит через `panel/i18n.js` + `locales/*.json`. Панель с
  `whenHidden: keep` на событие воркера список не перезагружает — иначе сброс «N new» произойдёт, пока пользователь не смотрит.

## Orca: UI, таб, тема

- **Полноэкранный таб открыть «из воздуха» нельзя**: кастомный редактор открывается
  только файлом. Приём Git Control — файл-маркер в корне workspace (`Git.control`),
  добавленный в `.git/info/exclude`, затем `editor.open({ workspaceId, path })` или
  `orca file open <file> --worktree path:<top> --focus --json`. Для нас —
  `Sentry.sentry` (расширение строчными: phone-клиент матчит регистрозависимо).
- `workspace.readContext().workspaceId` может не совпасть с id из `workspace.list` —
  Git Control сопоставляет по терминалам, затем по id, затем по name+branch (только
  однозначно). Падать с понятным сообщением, если workspace не найден.
- **Web-клиент Orca (телефон) грузит фрейм одним sandboxed-документом** без доступа к
  соседним файлам — стили (`STYLES`) и модули (`MODULES`) инлайнятся в HTML build'ом
  (`tools/build.mjs`); экранировать `</style` и `</script` внутри.
- (2026-12-17, ORC-21, Orca 1.4.312) Точнее: desktop по умолчанию — isolated frame `orca-plugin-frame://`, отдаёт
  всю папку плагина (`<script src>`/`import`/`<link>` работают); телефон (RPC `plugins.readPanelEntry`), browser
  fallback и desktop с `ORCA_PLUGIN_ISOLATED_FRAMES=0` (настройка `experimentalPluginIsolatedFrames`) — только текст
  entry в `srcdoc` с CSP `default-src 'none'; script-src 'unsafe-inline'`. Смотреть desktop-фрейм — не доказательство
  для телефона; путь телефона на desktop воспроизводит `ORCA_PLUGIN_ISOLATED_FRAMES=0` (ADR 0011, дополнение ORC-21).
- Тема приходит CSS-переменными `--orca-background`, `--orca-foreground`,
  `--orca-destructive` (не классом); светлую тему определять по яркости фона и
  следить за `MutationObserver` на `<html>` (style/data-theme). Всё остальное —
  `color-mix` от этих двух. (ORC-16) Вся палитра — `panel/styles/theme.css` (слой `theme`, `--orca-*` только там;
  светлая — `html.light`), определение светлой темы и все подписки на смену — `initTheme()` в `panel/core/theme.js`.
  Неслоёные стили хоста сильнее любых наших `@layer`: шаблон фрейма вставляет без слоя
  `:where(html.light){color-scheme:light}`/`:where(html.dark){…}` (и `--orca-*`), так что `color-scheme` из `theme.css`
  фактически задаёт класс хоста на `<html>` (ADR 0011 §4).
- Панель: `ui: "html"` по умолчанию; `whenHidden: "keep"` сохраняет страницу между
  скрытиями (не полагаться на `visibilitychange`). `components`-панели для нас не
  подходят — нужна своя вёрстка стектрейса.
- В панели: `window.orca.plugin.request(name, input, { timeoutMs })`; запасной —
  `window.orca.host.call('plugin.request', …)`. В табе доступен
  `window.orca.document.get()` (содержимое файла-маркера).
- (2026-12-17, ORC-3) События воркера (`panels.post`) панель слушает через
  `window.orca.plugin.on(name, fn)` — не `window.orca.on` (там frame-события вроде `theme`).
- (2026-12-17, ORC-11) Язык Orca — `window.orca.locale` (BCP-47, `readonly`, `orca-frame.d.ts`); события смены нет
  (только `theme`) — читать при загрузке фрейма, смена языка видна после перезагрузки панели. В воркере локали нет вовсе;
  в манифесте v2 нет локализации строк плагина (`description`/`title`/settings — одним языком, у нас английский).
  До панели из брошенной ошибки воркера надёжно доходят только host-`code` и `message`: кастомный `code` Orca заменяет
  на `action_failed`, дополнительные поля не гарантированы — стабильный код ошибки несёт префикс `[code] ` в `message`
  (ADR 0007).
- `shell.openExternal` — только по клику/нажатию в фрейме, desktop; для чужого
  хоста Orca спросит пользователя (`opened: false` при отказе).
- (2026-12-17, ORC-6) У воркспейсов Orca (git worktree) `.git` — **файл** `gitdir: …/.git/worktrees/<name>`: exclude
  лежит в общем каталоге (`gitdir` → `commondir` → `info/exclude`), а не в `<root>/.git/info/`. Удаление файла не
  закрывает открытый таб, после `dev reload` таб восстанавливается из файла. Cmd/Ctrl-`keydown` во фрейме таба Orca
  пересылает хосту (`editor.keydown`) без `preventDefault`. `workspaceId` из `readContext` (воркер и фрейм) и id из
  `workspace.list` — одного вида `identity:wt2:local:<uuid>` (ADR 0012).
- (2026-12-17, ORC-6) Smoke таба: `dev request . tab.open` резолвит workspace по **текущему фокусу Orca** — перед
  **каждым** вызовом `orca worktree activate --worktree path:<свой>` и сверка `orca worktree show --worktree active`,
  а не один раз перед серией (фокус переключают владелец и другие агенты — маркер уйдёт в чужой workspace). Когда
  dev-папка плагина = workspace, запись маркера вызывает dev reload и фрейм таба перемонтируется, а `shot --editor`
  монтирует новый фрейм на каждый снимок — живое событие (`tab.show`) так не проверить; живой таб виден в
  `shot --window`.
- (2026-12-17, ORC-14) `editor.open` хоста строку не принимает — позиция только через CLI `orca file open <абс. путь>
  --worktree path:<корень> --line N --column M --focus --json` (из воркера через `execFile` работает, ответ
  `{ ok, result: { relativePath, opened } }`). Путь CLI Orca кладёт своим процессам в `ORCA_CLI_COMMAND` /
  `ORCA_CLI_BIN_DIR` (macOS: `…/Orca.app/Contents/Resources/bin/orca`). `dev request . frame.open` резолвит workspace
  по фокусу Orca, как `tab.open` (ADR 0013).
- Иконки панелей/status bar — фиксированный enum (`bug`, `bell`, `layers`…) или
  инлайн SVG-path (`engines.orca >= 1.4.274`).

## Orca: манифест и установка

- Формат 2 требует `engines.orca >= 1.4.245`; `statusBarItems`, `workspace:write`,
  `agent:launch`, `terminal:read` — `>= 1.4.248`; поднимать до «Since» самого нового
  поля. `publisher` не писать: его выводит Orca из владельца репозитория (`local` для
  папки).
- `id` — kebab-case; установочный ключ `<publisher>.<id>`. Ключи `stablyai.*`,
  `orca-*` зарезервированы.
- `contributes.events` — максимум 5; `hooks` — 8.
- (2026-12-16, ORC-2) `whenHidden: keep` у панели требует `engines.orca >= 1.4.291` —
  `orca plugin validate` отклоняет меньшее; у нас `>=1.4.291`.
- (2026-12-16) `orca plugin shot … --theme light` для html-панелей **не меняет** тему
  фрейма (снимок остаётся тёмным и у эталона Git Control) — светлую тему проверять в
  живой Orca с переключённой темой приложения.
- (2026-12-16) `orca plugin shot` принимает только ключ плагина (`local.sentry`),
  не путь; dev-плагин загружен из одной папки — перед удалением воркспейса, из которого
  он грузился, `orca plugin dev unload local.sentry`.
- (2026-12-18, ORC-34) Смена `id` (`orca-sentry` → `sentry`) меняет ключ плагина `local.orca-sentry` → `local.sentry`
  и сбрасывает dev-хранилище и секреты: подключения и токены добавляются заново (<owner-conn> — владелец вручную).
- Dev-цикл: `orca plugin dev load <dir> --approve <fp>`; изменение capabilities
  требует нового fingerprint; `dev watch` стримит логи и перезагрузки; `dev request`
  зовёт хендлер без панели.
- (2026-12-17, ORC-3) Fingerprint dev-загрузки привязан к `contentIdentity: dev:<путь
  папки>` — каждый новый воркспейс даёт новый fp при неизменных манифесте и доступе.
  Правки кода внутри той же папки нового одобрения не требуют; координатор перед
  одобрением сверяет список доступа в `orca plugin dev load <dir> --json` (без `--approve`).
- (2026-12-17, ORC-4) Dev-загрузка из воркспейса работает на **том же storage/secrets ключа
  `local.sentry`**, что и плагин владельца: в `connections.list` видны его реальные подключения, а
  `dev request … issues.list|projects.list` без `connectionId` идёт в его активный Sentry. В smoke передавать
  `connectionId` явно; если для снимка меняли активное, вернуть прежний `activeId` до `connections.delete`.
- (2026-12-17, ORC-4) `orca plugin shot` html-панели с `whenHidden: keep` снимает уже открытую страницу: повторный
  `dev load` без правок её не перезагружает, `visibilitychange` при съёмке не приходит — рефреш для снимка
  вызывать событием воркера (например, `connections.setActive` → `connections.changed`).
- (2026-12-17) **`orca plugin install <папка>` / UI «Local folder» копирует и хэширует все файлы,
  кроме корневого `.git/`** — `node_modules/` входит, а симлинк `node_modules/.bin/biome` от
  `bun install` даёт «unsafe file path or symlink» (то же у `plugin inspect`). Ignore-механизма
  и списка файлов в манифесте нет. `dev load` пропускает `node_modules/`, `.orca/`, `.git/`.
  Ставить из папки — только снимок `git archive <тег> | tar -x -C <dir>`; штатно — по Git URL с тега.
- (2026-12-17, ORC-32) **Сборка панели (`panel/sidebar.html`, `panel/tab-built.html`) не в `main`** — в
  `.gitignore`. Установка Orca (Git URL, каталог) берёт файлы коммита без шага сборки, поэтому
  `orca plugin install owner/repo` из `main` падает (entry нет), а с тега `vX.Y.Z` работает: релизный коммит
  делает `node tools/release.mjs --git` ([ADR 0011](decisions/0011-panel-modules-router.md), дополнение ORC-21).
  Ветка воркспейса и свежий clone без `node tools/build.mjs` — без панели: `orca plugin validate`/`dev load`
  жалуются на отсутствующий entry. `git switch` с релизного коммита на ветку удаляет страницы с диска (были
  отслеживаемыми) — release.mjs пересобирает их сам.
- (2026-12-17, ORC-8) Dev-папка на ключ одна: пока ключ занят папкой воркспейса, `dev load`/`dev reload` другой
  папки с тем же ключом падает `plugin_invalid … no plugin found`. Возврат на main при приёмке — сначала
  `orca plugin dev unload <папка воркспейса>`, затем `dev load <main>`.

## Sentry API

- Base: `<host>/api/0/`; auth `Authorization: Bearer <token>`. Регионы sentry.io
  (`us.sentry.io`, `de.sentry.io`) — просто другой host в подключении.
- Список: `GET organizations/{org}/issues/?query=…&project=…&environment=…&statsPeriod
  =…&sort=date|new|freq|user|trends|recommended&limit≤100&cursor=…`; `query` по
  умолчанию `is:unresolved`, пустая строка = всё; `project=-1` = все. Пагинация —
  заголовок `Link` (`rel="next"; results="true|false"; cursor="…"`), не тело.
  Scope `event:read`.
- Детали: `GET organizations/{org}/issues/{id}/` (activity, firstRelease, tags,
  stats); комментарии `…/issues/{id}/notes/`; активность `…/issues/{id}/activities/`.
- Событие: `GET organizations/{org}/issues/{id}/events/{latest|oldest|recommended|
  <eventId>}/` → `entries` (exception/stacktrace с `context`, breadcrumbs, request),
  `tags`, `user`, `previousEventID`/`nextEventID` (`collapse=adjacentEvents` их
  отключает); `llmFormat=json|markdown|xml` добавляет поле `formatted` — основа
  для «Fix with AI» (этап 3).
- Действия: `PUT organizations/{org}/issues/?id=A&id=B` с телом `status:
  resolved|unresolved|ignored|resolvedInNextRelease`, `statusDetails` (`inNextRelease`,
  `inRelease`, `inCommit`, `ignoreDuration`, `ignoreCount`…), `substatus:
  archived_until_escalating|archived_forever|…`, `assignedTo: user:<id>|team:<id>`,
  `priority`, `isBookmarked`, `hasSeen`, `merge`, `discard`. **Без `id` статусные
  апдейты применяются ко всем issues по фильтру** — всегда передавать `id`. Scope
  `event:write`; до 1000 id за раз.
- Справочники: `organizations/{org}/projects/` (scope `org:read`), `…/members/`
  (`member:read`; `user.id` — то, что нужно для `assignedTo`), `…/teams/`.
  «Assign to me» — `users/me/` → `user:<id>`.
- Старые self-hosted (< 2023) не знают org-scoped путей `…/issues/{id}/…` — fallback
  на `/api/0/issues/{id}/` только отдельным решением (guardrail 3). У владельца
  self-hosted ≥ 24.x.
- Лимиты: при опросе уведомлений не чаще раза в минуту на подключение.
  (Уточнение 2026-12-16, research/sentry-api-mvp:) на 429 Sentry **не ставит
  `Retry-After`** — читать `X-Sentry-Rate-Limit-Reset` (unix seconds UTC) и
  `-Remaining`; тело `{"detail": "…too frequently. Limit is N requests in W seconds"}`.
- (2026-12-16) **Organization Auth Token `sntrys_…` для issues не годится** — у него
  единственный scope `org:ci` → 403. Нужен Personal Token `sntryu_…` (с ним работают
  `users/me`, `assigned:me`, `hasSeen/isBookmarked`) или Internal Integration token
  (64 hex без префикса; «me»-функции недоступны — `users/me` → 403 «requires a
  user»). Минимум scopes: `event:read`, `event:write`, `org:read`, `member:read`,
  `project:read`. Предупреждать при вводе `sntrys_`.
- (2026-12-16) Проверка подключения: `GET /api/0/` (без org) → `{ user|null,
  auth.scopes }` — проверяет токен и scopes; затем `GET organizations/{org}/?detailed=0`.
  Org не найдена → 404; нет членства/scope → 403 без различимого текста. Версию
  self-hosted через API узнать нельзя.
- (2026-12-16) Тело ошибки: `detail` — строка **или объект** `{code, message, extra}`
  (`sso-required`, `2fa-required`, `user-required`…) — парсер принимает оба.
- (2026-12-16) Список: `count` — строка; `stats` приходят по умолчанию за `24h`
  (`groupStatsPeriod=""` или `collapse=stats` отключает — дешевле для опроса
  уведомлений); `environment` — параметр endpoint'а, не токен query; `is:unhandled` нет —
  `error.unhandled:true`. Событие: `environment` только тег; frames **oldest-first** —
  для показа переворачивать (кроме python); `collapse=adjacentEvents` отключает
  prev/next. `substatus`/`priority` на ранних 24.x могут отсутствовать — optional.
- (2026-12-17, ORC-5) Строка `context` кадра минифицированного JS может быть очень длинной (контракт API длину не
  ограничивает; на реальных событиях не проверено) — `trim-event` режет и её (300 символов), а не только `vars`,
  breadcrumbs и `request.data`; урезанное считается в `truncated` (ADR 0008).
- (2026-12-17, ORC-10) `scopes` в storage — снимок на момент последней «Проверить» (`checkedAt`):
  у Internal Integration scopes редактируются в Sentry без смены токена, и снимок устаревает молча.
  Поэтому `can()` — только для дизейбла в UI; 403 от Sentry на действие обрабатывать всё равно
  (ADR 0006).
- (2026-12-17, ORC-7) Bulk `PUT …/issues/?id=…` отвечает **только применёнными полями** (`status`, `statusDetails`,
  `assignedTo`-актор…), не списком issues — актуальное состояние issue после действия надо перечитать
  `GET …/issues/{id}/` (ADR 0010). `members/` отдаёт и приглашённых без аккаунта (`user: null`) — назначить их нельзя.
- (2026-12-17, ORC-22) График issue — `GET organizations/{org}/events-stats/?query=issue.id:{id}&yAxis=count()&yAxis=count_unique(user)&statsPeriod=…&interval=…&project=-1&dataset=errors` (по исходникам Sentry 24.8): два `yAxis` → ответ `{ "count()": { data: [[сек, [{count}]]…] }, "count_unique(user)": {…} }` (при одном — `{ data }` без обёртки); пустая корзина — значение `[]`; неверный `interval` Sentry молча заменяет своим; без `partial=1` текущая незаполненная корзина отрезается (у свежей issue «нет событий» при живом итоге). Без `project` берутся только проекты пользователя, `-1` — все доступные. Уникальных пользователей по корзинам не сложить — итог за период даёт `GET …/events/?field=count()&field=count_unique(user)&per_page=1` (`data[0]`). `dataset=errors` только для `issueCategory: error` (и отсутствующей), для остальных — `issuePlatform`, иначе ряды пустые. `events-timeseries` — новый эндпоинт, на self-hosted 24.x его нет.

## @tanstack/query-core (вендор панели, ADR 0014)

- (2026-12-17, ORC-23; документация v5 через context7, на 5.108.8 подтвердить в ORC-25) Ванильный `QueryClient`
  подписывается на `focusManager`/`onlineManager` только после `client.mount()`. `focusManager` по умолчанию слушает
  **только `visibilitychange`** — при `whenHidden: keep` его может не быть; свой слушатель — `setEventListener`, где
  колбэк без аргумента переоценивает фокус и будит наблюдателей, а `false` ставит повторы на паузу (blur фрейма в
  Orca — не повод). `networkMode` по умолчанию `'online'` смотрит `navigator.onLine` фрейма — для запросов к воркеру
  по IPC это ложный сигнал, нужен `'always'`. В Node `isServer === true`: `gcTime` по умолчанию `Infinity`.
- (2026-12-17, ORC-25; подтверждено на 5.108.8) `client.mount()` обязателен; `isServer === true` в Node, так что
  `gcTime` по умолчанию `Infinity` и таймеров сборки мусора нет. Камни обёртки (`kit/panel/query.js`): слушатели
  `QueryObserver` зовутся **синхронно**, в том числе изнутри `subscribe`, — kit оборачивает их в
  `notifyManager.batchCalls`; `undefined` в опциях наблюдателя перекрывает умолчания клиента (`staleTime: undefined` →
  0) — пустые поля выбрасываются; `refetch`/`fetchNextPage` с `cancelRefetch: true` по умолчанию отменяют идущий запрос —
  kit передаёт `false` (двойной клик не плодит запросы); `MutationObserver` держит мутацию с `variables` в
  `MutationCache`, пока он к ней привязан, а `gcTime: 0` этого не меняет (и вместе с `reset` зацикливает `scheduleGc` у
  идущей мутации) — для `secret: true` kit убирает запись из кеша на `success`/`error`, `variables` при этом живут в памяти
  наблюдателя до `reset`/следующего `mutate`/`destroy` компонента (в storage, файлы и логи не попадают); колбэки мутаций в 5.108 получают последним аргументом контекст клиента (kit подменяет его
  на себя). `fetching`/`mutating` доставляют первое значение асинхронно (состояние на момент доставки), далее — при изменении.
- (2026-12-17, ORC-24) Сборка вендора (`bundleVendor`, `tools/build.mjs`) понимает только форму ESM из
  `build/modern` 5.108.8: одностроч/многострочные `import { a, b as c } from "./x.js";` и `export { a, b as c };`
  (классы — `var X = class`, без `export const`/`export *`); другая форма в новой версии — ошибка сборки, не молчание.
  Деструктуризация импорта — снимок: build допускает в экспортах только `const`/`function`/`class`/`var X = class|function|{`. Граф файлов пакета без
  циклов, все 23 файла достижимы из `index.js`. Документ панели с вендором ~382 KB (было ~202 KB), тест держит ≤ 768 KiB.

- (2026-12-17, ORC-25, smoke на desktop: временный лог событий во фрейме + `createQueryKit` с `focus: { window, document }`,
  `refetchOnFocus`, `staleTime: 0`; правка убрана) **Сайдбар, `whenHidden: keep`:** `visibilitychange` (и `hidden`, и `visible`),
  `window` `focus` и `blur` во фрейм **доходят**. Показ панели (`orca plugin open`, `plugin shot`) даёт `visibilitychange` →
  `visible` и через ~0.2 с `focus` (`document.hasFocus()` в момент `visible` ещё `false`); `blur` приходит сам по себе (~1 с после
  показа) — поэтому kit не снимает фокус по `blur`. Свёрнутая панель получает `hidden`. Запросы kit ушли на каждый `visible`/`focus`
  и не уходили на `hidden`/`blur`: свой `focusManager`-слушатель работает во фрейме Orca. **Таб:** при показе страница получает
  `hidden` → `visible` за ~0.1 с после загрузки; других переходов не проверяли. Не проверено без рук владельца: смена окна
  приложения, клик в терминал и обратно, смена таба Orca (`orca worktree activate` туда-обратно событий видимости надёжно не
  отличил от шума `shot`), web-клиент. Решение: `refetchOnFocus` у списка оставить — `staleTime: 15_000` отсекает лишние запросы.
  **`window.__REDUX_DEVTOOLS_EXTENSION__`:** `undefined` и во фрейме сайдбара, и во фрейме таба (desktop); `connectDevtools` без
  расширения — no-op без ошибок. Web-клиент в Chrome с расширением не проверялся. `orca plugin dev request <dir> tab.open` пишет
  маркер `Sentry.sentry` в **текущий** воркспейс Orca (после `worktree activate main` — в рабочее дерево main): перед ним активируйте свой.

- (2026-12-17, ORC-25) Известное ограничение сборки: проверка дублей `bundleModules` не знает имена верхнего уровня `i18n.js`
  (он вне `MODULES`) — имя из kit/панели, совпавшее с ними, проявится `SyntaxError` в странице, а не ошибкой build.

## Процесс (локальные камни)

- `node --test <dir>/` в Node 24 не работает — glob-паттерны файлов.
- Хук `guard-bash` матчит текст команды целиком: строка «git commit … Co-Authored-By»
  в `echo`/кавычках тоже блокируется.
- (2026-12-17, ORC-13) Модули панели склеиваются в одну область видимости (ADR 0011): забытый `import` в исходнике
  при сборке не виден (имя найдётся в соседнем модуле), а в ESM-исходнике — `ReferenceError`. Проверка:
  `bunx biome lint --only=correctness/noUndeclaredVariables --only=correctness/noUnusedImports panel`; тест
  «модули грузятся в Node» ловит обращение к `window`/`document` на верхнем уровне.
- (2026-12-17, ORC-23) `biome.jsonc` включает `panel/**` целиком: вендор в `panel/vendor/` без исключения
  `!panel/vendor` Biome переформатирует и отлинтует (дифф в чужом коде, падение гейта); `kit/` в `files.includes`
  нет — добавить вместе с ним.
