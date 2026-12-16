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
  соседним файлам — `style.css` и `app.js` инлайнятся в HTML build'ом
  (`tools/build.mjs`); экранировать `</style` и `</script` внутри.
- Тема приходит CSS-переменными `--orca-background`, `--orca-foreground`,
  `--orca-destructive` (не классом); светлую тему определять по яркости фона и
  следить за `MutationObserver` на `<html>` (style/data-theme). Всё остальное —
  `color-mix` от этих двух.
- Панель: `ui: "html"` по умолчанию; `whenHidden: "keep"` сохраняет страницу между
  скрытиями (не полагаться на `visibilitychange`). `components`-панели для нас не
  подходят — нужна своя вёрстка стектрейса.
- В панели: `window.orca.plugin.request(name, input, { timeoutMs })`; запасной —
  `window.orca.host.call('plugin.request', …)`. В табе доступен
  `window.orca.document.get()` (содержимое файла-маркера).
- `shell.openExternal` — только по клику/нажатию в фрейме, desktop; для чужого
  хоста Orca спросит пользователя (`opened: false` при отказе).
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
- Dev-цикл: `orca plugin dev load <dir> --approve <fp>`; изменение capabilities
  требует нового fingerprint; `dev watch` стримит логи и перезагрузки; `dev request`
  зовёт хендлер без панели.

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
- Лимиты: 429 с `Retry-After` — уважать; при опросе уведомлений не чаще раза в
  минуту на подключение.

## Процесс (локальные камни)

- `node --test <dir>/` в Node 24 не работает — glob-паттерны файлов.
- Хук `guard-bash` матчит текст команды целиком: строка «git commit … Co-Authored-By»
  в `echo`/кавычках тоже блокируется.
