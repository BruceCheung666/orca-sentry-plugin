# Исследование: Sentry Web API для MVP

Дата: 2026-12-16. Источники: docs.sentry.io (pagination, list-an-organizations-issues,
retrieve-an-issue-event, update-an-issue, environments, auth-tokens, token-formats,
retrieve-an-organization), код getsentry/sentry master (`src/sentry/api/serializers/models/
group.py`, `group_stream.py`, `actor.py`, `event.py`, `src/sentry/api/helpers/group_index/
index.py`, `src/sentry/issues/issue_search.py`, `src/sentry/api/exceptions.py`,
`middleware/ratelimit.py`, `api/permissions.py`, `api/urls.py`), develop.sentry.dev/self-hosted.
Вопрос: детали, нужные для клиента MVP — пагинация, поля элемента списка, синтаксис
query, структура события, текущий пользователь, environments, ошибки, токены, проверка
подключения, отличия self-hosted.

## Краткий ответ

MVP закрывается четырьмя вызовами: `GET /organizations/{org}/issues/` (список + `stats`
по умолчанию за 24h, Link-пагинация), `GET /organizations/{org}/issues/{id}/events/
latest|recommended/` (карточка), `PUT /organizations/{org}/issues/?id=…` (действия),
`GET /users/me/` (текущий пользователь — только user-token). **Org Auth Token
(`sntrys_`) для issues не годится** — единственный scope `org:ci`; нужен Personal Token
(`sntryu_`) или Internal Integration token. Self-hosted: пути те же, Seer/autofix
недоступны, версии сервера в API нет.

## 1. Пагинация

- Заголовок `Link`, два элемента через запятую: `<url>; rel="previous|next";
  results="true|false"; cursor="<id>:<offset>:<is_prev>"`. Пример: `rel="next";
  results="true"; cursor="0:100:0"`.
- Следующая страница есть, пока у `rel="next"` `results="true"`. Курсоры возвращаются
  всегда (и для пустых страниц) — docs: пригодно для поллинга новых данных.
- `per_page` у issues нет; размер страницы — `limit` (max 100). Невалидный cursor →
  400 `ParseError("Invalid cursor parameter.")`.

## 2. Элемент списка issues

- Базовые поля всегда: `id, shareId, shortId, title, culprit, permalink, logger, level,
  status, statusDetails, substatus, isPublic, platform, priority, priorityLockedAt,
  project{id,name,slug,platform}, type, issueType, issueCategory, metadata, numComments,
  assignedTo, isBookmarked, isSubscribed, subscriptionDetails, hasSeen, annotations` +
  seen-stats `count, userCount, firstSeen, lastSeen` (**`count` — строка**) + `isUnhandled`.
- `assignedTo` (ActorSerializer): user → `{type:"user", id:"<str>", name, email}`; team →
  `{type:"team", id:"<str>", name}`; `null` если не назначен.
- `stats`: `{<период>: [[ts, count], …]}` — ключ равен запрошенному `groupStatsPeriod`;
  без параметра → `"24h"` (stats приходят по умолчанию). `""` отключает; допустимы `""`,
  `24h`, `14d`, `auto`; иное → 400.
- `collapse` (повторяемый): `stats` — убирает `stats/lifetime/filtered/sessionCount` и
  snuba-запросы (дешевле — для опроса уведомлений); `base` — только `id` + seen-stats.
- `expand`: `owners`, `integrationIssues`, `sentryAppIssues`, `sessions`,
  `latestEventHasAttachments`. `expand=inbox` в master stream-сериализаторе не
  обрабатывается (в docs упомянут — расхождение).
- `hasSeen/isBookmarked/isSubscribed` считаются по `request.user`; для токенов без
  пользователя (org token, internal integration) — всегда `false`.
- `priority`: `low|medium|high`. `query` по умолчанию `is:unresolved`; пустая строка =
  все. `environment` — массив имён, `project` — массив id или `-1`. Scopes `event:read`.
- Project-scoped `/projects/{org}/{proj}/issues/` — deprecated в пользу org-endpoint.

## 3. Шпаргалка query

- `is:` статусы `unresolved | resolved | ignored | archived` (синоним ignored) |
  `reprocessing`; субстатусы `new | ongoing | regressed | escalating |
  archived_until_escalating | archived_forever | archived_until_condition_met`; прочее
  `assigned | unassigned | linked | unlinked | for_review` (последний подтверждён только
  сниппетом поиска). `is:unhandled` нет — `error.unhandled:true`.
- `assigned:me | none | my_teams | #team-slug | <email|username>`;
  `assigned_or_suggested:`; `bookmarks:me`. `me` без пользователя в request → пустой
  результат, т. е. с org/integration-токеном `assigned:me` бесполезен.
- `level:error|warning|fatal|info|debug`, `release:<ver>|latest`, `firstRelease:`,
  `has:<tag>`, `age:-24h`, `firstSeen:`, `lastSeen:+30d`, `timesSeen:>100`,
  `issue.priority:high`, `issue.category:error`, `issue.type:`.
- `environment` — параметр endpoint'а, не токен query. Свободный текст матчится
  частично по message/title. Негация `!key:value` — стандарт парсера (для issues docs
  не подтверждают).

## 4. Событие

- Top-level: `id, eventID, groupID, projectID, size, entries, dist, message, title,
  location, culprit, user, contexts, sdk, context (extra), packages, type, metadata,
  tags[{key,value}], platform, dateCreated, dateReceived, errors, occurrence,
  fingerprints, groupingConfig, _meta, release{version,…}, userReport, sdkUpdates,
  resolvedWith, nextEventID, previousEventID`. **`environment` top-level нет** — только
  тег `environment`.
- `entries[]`: `{type, data}`. Типы: `exception`, `stacktrace`, `threads`,
  `breadcrumbs`, `request`, `message`, `template`, `debugmeta`, `csp`, `hpkp`,
  `expectct`, `expectstaple`, `nel`, `spans`.
  - `exception.data`: `{values[], hasSystemFrames, excOmitted}`; value: `{type, value,
    mechanism{type, handled, synthetic, description, help_link, data, is_exception_group,
    exception_id, parent_id}, threadId, module, stacktrace, rawStacktrace}`.
  - `stacktrace`: `{frames[], framesOmitted, registers, hasSystemFrames}`. Frame:
    `filename, absPath, module, package, platform, instructionAddr, symbolAddr,
    function, rawFunction, symbol, context [[lineNo, text], …], lineNo, colNo, inApp,
    trust, errors, lock, sourceLink` + условно `vars`, `addrMode`,
    `map/origFunction/origAbsPath/origFilename/origLineNo/origColNo/mapUrl`,
    `symbolicatorStatus`. **Порядок frames — oldest-first**; UI Sentry переворачивает
    для всех платформ кроме python.
  - `threads`: `{values[{id, current, crashed, name, state, heldLocks, stacktrace}]}`.
  - `breadcrumbs`: `{values[{type, timestamp, level, message, category, data,
    event_id}]}` — лимита в сериализаторе нет (SDK по умолчанию до 100).
  - `request`: `{apiTarget, method, url, query, fragment, data, headers [[k,v],…],
    cookies, env, inferredContentType}`.
- Тяжесть: по коду оценить нельзя; эмпирически тяжёлое — `vars` в frames (python/php),
  `breadcrumbs` с `data`, `request.data/headers`, `contexts`. Поле `size` приходит с
  сервера. `collapse=adjacentEvents` отключает prev/next (экономия).
- `event_id` принимает `latest|oldest|recommended|<id>`; scope `event:read`.

## 5. Текущий пользователь и assignedTo

- `GET /api/0/users/me/` — только с Personal/OAuth токеном; org-token и
  internal-integration → 403 («This action requires a user.»). Ответ: `id, name,
  username, email, avatar, emails[]…`. Отдельной docs-страницы нет.
- Альтернатива/проверка: `GET /api/0/` → `{version:"0", user: <user|null>,
  auth:{scopes:[…]}}` — `user` null для org-token; годится для проверки scopes.
- `assignedTo` в PUT: `<user_id>`, `user:<user_id>`, `<username>`, `<email>`,
  `team:<team_id>`; снять — `assignedTo: ""` (docs явно не подтверждают). В ответе —
  объект ActorSerializer.

## 6. Environments

- `GET /api/0/organizations/{org}/environments/?visibility=visible|hidden|all` →
  `[{id:"1", name}]`; scope `org:read`.
- Per-project: `GET /api/0/projects/{org}/{proj}/environments/` → `[{id, name,
  isHidden}]`; scope `project:read`.

## 7. Ошибки

- Стандарт DRF: `{"detail": "<text>"}`. 401: `"Invalid token"` / `"Invalid org
  token"`. 403 нет scope: «You do not have permission to perform this action.»
  (заголовок `WWW-Authenticate: Bearer error="insufficient_scope"` на 24.x/25.x не
  ставится). 404: `"The requested resource does not exist"`.
- Sentry-специфичные: вложенная форма `{"detail": {"code": "sso-required", "message":
  "…", "extra": {…}}}` — коды `sso-required`(401), `2fa-required`(401),
  `member-disabled-over-limit`(401), `superuser-required`(403), `user-required`(403),
  `sudo-required`(401). **Парсер принимает `detail` и как строку, и как объект.**
- 429: `{"detail": "You are attempting to use this endpoint too frequently. Limit is
  {n} requests in {w} seconds"}` или «…Concurrency limit is {n}». **`Retry-After` не
  ставится.** На всех ответах: `X-Sentry-Rate-Limit-Limit`, `-Remaining`, `-Reset`
  (unix seconds UTC), `-ConcurrentLimit`, `-ConcurrentRemaining`.
- «Нет org» → 404; org есть, но токен не член/нет scope → 403 без различимого текста.
  Надёжно различать scope-проблемы — `GET /api/0/` → `auth.scopes`.

## 8. Токены и scopes

- Personal (User Auth) Token `sntryu_[a-f0-9]{64}` — scopes задаются при создании;
  единственный тип, с которым работают `users/me`, `assigned:me`, `bookmarks:me`,
  `hasSeen/isBookmarked`.
- Organization Token `sntrys_…` — единственный scope `org:ci`; issues endpoints → 403.
  **Для MVP не подходит** — предупреждать при вводе по префиксу.
- Internal Integration token — без префикса, `[a-f0-9]{64}`; scopes редактируемые;
  действует от имени организации (нет user → «me»-функции недоступны).
- Service account `sntrym_…` — новое, для CI.
- Минимум scopes для MVP: `event:read`, `event:write`, `org:read`, `member:read`,
  `project:read`.

## 9. Проверка подключения / версия

- Дешевле всего: `GET /api/0/` (без org) → токен + `auth.scopes` + `user`; затем `GET
  /api/0/organizations/{org}/?detailed=0` (scope `org:read`) → `id, slug, name, status…`
  без projects/teams.
- Версию self-hosted публичным API узнать нельзя (в `/api/0/` только `version:"0"`;
  `/api/0/internal/environment/` superuser-only и без версии; `/_health/` — 200/500).

## 10. Self-hosted vs sentry.io

- URL-ы одинаковые: `create_group_urls()` монтируется под `^organizations/{org}/issues/`
  и под legacy `^(?:issues|groups)/` («deprecated for cellularization»). Общие саброуты:
  `events/`, `events/{latest|oldest|recommended|id}/`, `notes/`, `activities/`,
  `hashes/`, `tags/`, `attachments/`, `similar/`, `user-feedback/`, `current-release/`.
  Org-only: `autofix/`, `summarize/`, `related` (Seer).
- Seer/Autofix/summarize на self-hosted недоступны (closed source); `seerFixabilityScore`
  и т. п. — null. `events/recommended/` на self-hosted есть.
- Версионные различия 24.x vs 25.x по issues не найдены; риск — отсутствие
  `substatus`/`priority` на ранних 24.x — обрабатывать как optional.

## Не найдено / не подтверждено

- Дефолт и максимум `limit` в search backend (docs: max 100).
- `expand=inbox` и `collapse=unhandled` в master-коде отсутствуют, хотя есть в docs.
- `is:for_review` подтверждён только сниппетом поиска.
- Message interface external_type `message` — из примеров docs, не из кода.
- Способ узнать версию self-hosted через API; фактические размеры частей события.
