# Decisions — архитектурные и продуктовые решения (ADR)

Одно решение — один файл `NNNN-<slug>.md`: контекст, решение, последствия, дата и
кто решил. Решение владельца фиксируется сразу; пересмотр — новый ADR со ссылкой
на старый (старый не переписывать, пометить «заменён NNNN»).

| ADR | Решение |
|---|---|
| [0001-mvp-shape.md](0001-mvp-shape.md) | Форма MVP: сайдбар + таб через файл-маркер, HTML-UI, токены в `orca.secrets`, self-hosted ≥ 24.x, «триггерить» = действия над issue, уведомления о новых issue |
| [0002-release-model.md](0002-release-model.md) | Changesets без npm: тикет кладёт `.changeset/<slug>.md`, релиз — `node tools/release.mjs` (бамп `version`, CHANGELOG), тег — по слову владельца |
| [0003-ui-plain-js.md](0003-ui-plain-js.md) | UI — чистый HTML/JS с `h()`, без React и сборщика; свои DOM-обвязки (мини-jQuery) заводить по прецеденту повторов |
| [0004-biome.md](0004-biome.md) | Biome — форматтер + линтер (`useBlockStatements`), единственная dev-зависимость; гейт `bun run format && bun run check`, pre-commit хук |
| [0005-sentry-client-errors.md](0005-sentry-client-errors.md) | Клиент Sentry: `SentryError.code` — host-код Orca, код Sentry в `detail.code`; `request()` → `{ status, data, next, previous }`, `resetAt` в мс; подключения — `worker/connections.mjs` + `resolveConnection` |
| [0006-token-scopes.md](0006-token-scopes.md) | Scopes токена: `scopes/tokenKind/checkedAt` в storage после «Проверить»; проверка в диалоге до save — кеш в памяти по sha256(url+токен); новый токен сбрасывает; `can()` — только для UI |
| [0007-i18n.md](0007-i18n.md) | Переводы ru/en: язык из `window.orca.locale`, каталоги `locales/*.json` (i18next-подмножество), код ошибки воркера — префиксом `[code]` в `message`, воркер локали не знает |
| [0008-event-trim.md](0008-event-trim.md) | Событие для карточки: `trimEvent` из whitelist-полей, лимиты по частям и бюджет 900 KiB по шагам, `truncated` — счётчики; кадры и исключения newest-first (кроме python); «Назад» — список без перезагрузки |
| [0009-notify-poller.md](0009-notify-poller.md) | Опрос новых issues: `diffNew` + storage `notify.v1:<id>`, 429 → пауза до `resetAt`, язык уведомлений — панель шлёт `notify.locale`, воркер рендерит `createI18n` по каталогам и хранит `notify.locale` в storage |
| [0010-issue-actions.md](0010-issue-actions.md) | Действия над issue: `issues.update` — строгий whitelist `ids`/`patch` до сети, PUT только с `id`, перечитывание в формат `issues.get`; панель — оптимизм с откатом, своё `issues.changed` игнорирует |
| [0011-panel-modules-router.md](0011-panel-modules-router.md) | Панель: ESM-модули `core/` + `views/` + `shell.js`/`app.js`, build склеивает по явному `MODULES` в один `<script>` (срез `import`/`export`, дубли имён — ошибка); роутер `{ name, params }` со стеком «Назад» в самом роутере, не в `location`; сборка — блоки под баннерами файлов, в коммитах, свежесть — `build.mjs --check` в гейте (ORC-21) |
| [0012-tab-marker-layout.md](0012-tab-marker-layout.md) | Таб: маркер `Sentry.sentry` (`tab.open`: workspace → git exclude через `commondir` → `editor.open`), событие `tab.show`, подменяемый `layout` в `shell.js` + `layouts/tab.js`, закреплённое подключение `pickConn` |
| [0013-open-frame.md](0013-open-frame.md) | Кадр → редактор: нормализация пути кадра, суффиксы в корне workspace (`stat` + `realpath` внутри корня), `orca file open --line --column` через `execFile`, фолбэк `editor.open` без строки |
| [0014-kit.md](0014-kit.md) | kit для панелей Orca-плагинов (`kit/panel/`): `Component` (один уровень наследования, поиск в `root`, автоотписка) и `Outlet`, `ctx` без контейнера, `createStore` + `select` (сериализуемо), `createQueryKit` над `@tanstack/query-core` (ключ = `[хендлер, вход]`, повторы по кодам, свой `focusManager`, инвалидация по событиям воркера), слоты раскладки, логгер/DevTools; сборка: вендор → `__kit` → панель; мутации с секретом без следа в кеше и логах; порядок миграции: слоты → карточка → список → подключения → удаление `core/state.js`; заменяет части 0011 п. 2–6 и 0012 п. 5–7 |
