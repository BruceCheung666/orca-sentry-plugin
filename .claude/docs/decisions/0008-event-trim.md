# 0008 — Урезание события Sentry для карточки issue

Дата: 2026-12-17. Решил: воркер ORC-5 (техническое решение в рамках тикета; контракты `issues.get`/`issues.event`
и правила `trim-event` заморожены в тикете).

## Контекст

Событие Sentry бывает в мегабайты (`vars` кадров, breadcrumbs с `data`, `request.data`, потоки), а ответ хендлера
Orca принимает ≤ 1 MiB. Разбиение на `__parts` — страховка, но карточке нужен один быстрый ответ ≤ 900 KiB.
Реальных размеров событий владельца нет — лимиты взяты из критериев тикета.

## Решение

1. `worker/trim-event.mjs` — чистая функция `trimEvent(raw, { maxBytes = 900 KiB })`: ответ строится **из
   whitelist-полей** контракта, поэтому `vars`, `registers`, `debugmeta`, `_meta`, `packages`, `sdkUpdates`, а
   также `request.cookies`/`request.env`, `sdk`, `fingerprints` и прочее не копируются вовсе. Сырой объект в ответ
   не попадает.
2. Лимиты по частям: контекст кадра — строки `lineNo ± 2` (≤ 5; без `lineNo` — пусто), строка контекста ≤ 300
   символов (минифицированный JS), прочие строки ≤ 1 KiB (`message`/`value` ≤ 8 KiB); breadcrumbs — последние 100,
   `data` > 1 KiB → `{ truncated: true }`; `request.data` > 4 KiB → строка, обрезанная до 4 KiB; теги ≤ 200,
   заголовки ≤ 100, значений исключения ≤ 50, потоков ≤ 100.
3. Порядок: кадры **и значения исключения** — newest-first (как UI Sentry), кроме `platform === 'python'`.
   Одиночный `stacktrace`-entry (сообщение с `attach_stacktrace`) → значение исключения с `type: null`.
   `threads` — только если entry есть: `{ values: [{ id, name, current, crashed, frames }] }`.
4. Бюджет: если после лимитов JSON > `maxBytes`, по шагам — кадры непадавших потоков → все потоки →
   breadcrumbs до 30 → контекст системных кадров → стеки длиннее 100 кадров до 50 первых + 50 последних →
   заголовки и тело request → весь контекст → все breadcrumbs; последний рубеж — значения исключения без кадров.
   Применение бюджета — `truncated.size: true` (панель показывает предупреждение).
5. `truncated` — счётчики урезанного: `vars`, `registers`, `context`, `lines`, `strings`, `pairs`, `tags`,
   `breadcrumbData`, `requestData`, `frames`, `threadFrames`, `threads`, `exceptions`, `breadcrumbs: { total,
   kept }`, `removed: ['debugmeta', '_meta', 'packages', 'sdkUpdates']` (что было в событии), `size`. Малое событие
   без тяжёлых частей → `{}` или только эти ключи.
6. `issues.get` — поля `toIssue` списка без `level`/`stats` + `firstRelease`/`lastRelease` (`{ version, shortVersion }
   | null`) + `tags: [{ key, name, totalValues }]` (≤ 100). `id` и `eventId` валидируются до запроса (`id` —
   `[\w.-]{1,64}`, но не из одних точек: `.`/`..` `new URL` схлопнул бы как сегмент пути; `eventId` — алиасы
   `latest|oldest|recommended` или hex/uuid) — в путь Sentry не попадают `..` и `/`. `collapse=adjacentEvents` не
   передаётся: prev/next нужны навигации.
7. Панель: вьюха `issue` (`state.issueId`, `state.eventId` — запрошенный алиас или id, «Обновить» перечитывает
   именно его). «Назад» возвращает список без перезагрузки (иначе «Ещё»-страницы урезались бы до первой) с прежней
   прокруткой, фильтрами и выделением. latest/oldest неактивны, когда соседей в ту сторону нет.

## Последствия

Новое поле события в карточке — правка whitelist в `trim-event.mjs` и теста. Полное событие (vars, все потоки) —
только в Sentry по «Открыть в Sentry». Таб (ORC-6) переиспользует ту же вьюху и ответы.
