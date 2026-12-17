# 0005 — Клиент Sentry API: форма ошибок и подключений

Дата: 2026-12-17. Решил: воркер ORC-3 (техническое решение в рамках тикета); отдельный модуль
`worker/connections.mjs` — одобрен координатором.

## Контекст

Критерий ORC-3: «`detail` строка|объект → `SentryError { status, detail, code }`». Поле `code`
у `SentryError` (ORC-2) — host error code Orca: по нему Orca решает, с каким кодом ошибка
дойдёт до панели (не из списка host-кодов → `action_failed`). Sentry тоже отдаёт `code`
(`sso-required`, `2fa-required`…) внутри объектного `detail`.

## Решение

1. `SentryError.code` остаётся host-кодом (`action_failed`); код Sentry — в `detail.code`.
   `detail` — строка как у Sentry, либо объект, ужатый до `{ code, message }` (`extra` бывает
   большим и уходит в панель). Текст detail обрезается до 300 символов; токен из текста
   вырезается (`***`), даже если сервер эхом вернул заголовок.
2. `request(conn, path, opts)` → `{ status, data, next, previous }`; `next`/`previous` —
   `{ cursor, results }` из `Link` или `null`. Путь — относительно `/api/0/`; org-scoped пути
   собирает `orgPath(org, rest)`.
3. 429 → `resetAt` в **миллисекундах** epoch (из `X-Sentry-Rate-Limit-Reset`, секунды) —
   сравнивается с `Date.now()` без пересчёта.
4. Сеть/таймаут → `status: 0`. Не-JSON на 2xx (страница логина, чужой сайт) — ошибка
   «ответ не похож на Sentry API», а не пустые данные.
5. Логика подключений — `worker/connections.mjs` (`createConnections`/`registerConnections`);
   `main.mjs` только регистрирует. `resolveConnection({ connectionId })` →
   `{ id, name, url, org, token }` — точка входа для `issues.*`-хендлеров
   (`input.connectionId ?? activeId`). Мутации storage сериализуются очередью.
6. `connections.test` с org-токеном `sntrys_`: 403 на `organizations/{org}/` не бросается —
   ответ `{ ok: false, org: null, warnings: ['organization token has only org:ci scope'] }`;
   остальные ошибки бросаются. `ok` = обе проверки прошли; предупреждения о scopes `ok` не
   снимают.

## Последствия

Панель различает причины по `e.status` (и `e.detail.code` для объектной формы), не по
`e.code`. Следующие хендлеры ходят в Sentry только через `request()` и берут подключение
через `resolveConnection`.

Дополнение (ORC-11): стабильный код ошибки для перевода — отдельно от `code`, префиксом `[code] ` в `message` (`SentryError.errorCode`); см. [0007-i18n.md](0007-i18n.md).
