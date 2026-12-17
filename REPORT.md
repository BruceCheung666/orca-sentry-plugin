Переводы ru/en готовы: панель берёт язык из `window.orca.locale` (`ru*` → русский, остальное → английский), все пользовательские строки `panel/app.js` идут через `t()`, каталоги — `locales/en.json` и `locales/ru.json` (i18next-подмножество, как велел владелец), ошибки воркера несут стабильный код. Гейт `bun run format && bun run check` зелёный: build, biome, 66 тестов (15 новых), `orca plugin validate` и `check` — ok. Smoke в живой Orca (fp `ap1-336a…`, одобрен): снимки списка и состояния 403 при текущем языке Orca — **английском**; русский проверен только тестами (`pickLocale`/`t`/плюралы), язык Orca не переключал по указанию координатора.

+++ ### Детали

**Новые файлы:** `panel/i18n.js` (`pickLocale`, `createI18n`, `t`, `tExists`, `fmtDate`/`fmtRelative`/`fmtNumber` через `Intl.*`), `locales/en.json` (эталон), `locales/ru.json`, `tests/i18n.test.mjs`, `.claude/docs/decisions/0007-i18n.md`, `.changeset/orc-11-i18n.md` (minor).

**Изменены:** `panel/app.js` (все строки → `t()`, `errText()`/`errCode()`, `fmtRelative`/`fmtDate`/`fmtNumber` вместо ручных `relTime`/`absTime`/`fmtCount`, `lang` документа = язык панели; локальные `t` переименованы в `res`), `panel/index.html` (+ `<script src="i18n.js">` перед `app.js`, `lang="en"`), `panel/sidebar.html` (сборка), `tools/build.mjs` (расширен: каталоги подставляются в плейсхолдер `/*@catalogs*/`, `i18n.js` без `export` идёт в тот же модуль перед `app.js`; сборка падает, если в странице нет тега `i18n.js`), `worker/errors.mjs`, `protocol.mjs` (`ERROR_CODES`), `connections.mjs`, `issues.mjs`, `sentry-api.mjs`, `chunk.mjs` (две строки), `main.mjs`, `orca-plugin.json` (только `description`, `title`, settings, `tooltip`, команда — на английском), тесты (`build`, `chunk`, `connections`, `issues-list`, `sentry-api`, `worker` — ожидаемые тексты/`errorCode`), `pitfalls.md`, ADR 0005 (одна строка со ссылкой), README решений.

**Решения и отклонения (согласованы с координатором):**
- Транспорт кода: Orca заменяет любой не-host `code` на `action_failed`, кастомные поля не гарантированы → стабильный код — префикс `[code] ` в `message` (`SentryError.errorCode`); `SentryError.code` остаётся host-кодом. Панель снимает префикс, показывает `t('error.<code>')` и дописывает `detail` Sentry (после первого `': '`) как есть; неизвестный код/нет префикса — `message` как есть. Params (`scope`, `resetAt`) в сообщение не кладутся. Проверено в живой панели: 403 → «Access denied — the token lacks permissions…: You do not have permission…».
- К замороженному списку добавлены `invalid_org`, `secrets_unavailable`, `answer_too_large`, `answer_expired`; неверный sort/period — английский `message` без кода.
- Статусы без кода (400 и т. п.) — `message` как есть.
- Нет `tab.html` (ORC-6): build и тест инлайна обходят `PAGES` (сейчас только `sidebar.html`); табу достаточно добавить тег `i18n.js` перед `app.js`.
- Нейтральные примеры в `placeholder` (`Prod`, `sntryu_…`, URL, `is:unresolved level:error …`) оставлены литералами: это не локализуемый текст. Названия разделов Sentry («Issue & Event», «Read & Write») не переводятся.
- Кириллица в `app.js`: тест вырезает комментарии (`/* … */` и `//` после пробела/разделителя) и ищет кириллицу в остатке; то же для `worker/*.mjs`.
- `tExists` добавлен в API `i18n.js` (в брифе — только pickLocale/t/fmt*): нужен `errText`, чтобы отличить известный код от неизвестного без `console.warn`.
- Уведомления ORC-8: воркер локали не знает — отмечено в ADR 0007, контракт ORC-8 уточнять при его запуске.

**Smoke:** фейковый Sentry на 127.0.0.1, smoke-подключение с явным `connectionId`; для снимков временно делал `setActive` на него и возвращал `activeId` <owner-conn> (как в ORC-4) — при возврате открытая панель перерисовывалась на активное подключение владельца (GET списка issues <owner-conn> от панели, как и в ORC-4); <owner-conn> не тестировал. После — `connections.delete`, в списке снова только <owner-conn>, `plugin logs` без ошибок, `errors: []` у обоих снимков. Снимки: `/tmp/orc11-shots/list.png` (список, «5 min. ago», «12.3K») и `/tmp/orc11-shots/error.png` (403).

**Открытые вопросы:** нет.
