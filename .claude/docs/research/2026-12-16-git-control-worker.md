# Исследование: воркер Git Control (эталон для `worker/main.mjs`)

Дата: 2026-12-16. Источник: `/tmp/orca-git-ext-src/repo/worker/main.mjs` (v0.17.1), номера
строк — по этому файлу; типы — `/Applications/Orca.app/Contents/Resources/plugins/types/`.
Вопрос: activate/deactivate, HTTP-клиент, опрос и уведомления, status bar,
settings/storage, определение workspace для файла-маркера, секреты, логирование.

## Краткий ответ

Один `export default function activate(orca)` (4854–5379), без `deactivate`. Оборачивает
`orca.panels.handle` (JSON-нормализация + чанкование), регистрирует хендлеры, команды,
подписку `workspace.changed` и три независимых цикла опроса — каждый с флагом `busy` и
своим `statusBar.update` id. HTTP-клиент — голый `fetch` с `AbortSignal.timeout`, ошибки —
`GitError` (`code='action_failed'`) с доп. полями `status`/`data`, доходящими до панели.
Workspace определяется через `workspace.list` + `workspace.readContext`.

## 1. activate / deactivate

1. `handle = orca.panels.handle.bind(orca.panels)`; `MAX_ANSWER = 960*1024`,
   `MAX_TOTAL = 48 MiB`; регистрируется `answer.part`.
2. Обёртка: `orca = { ...orca, panels: { ...orca.panels, handle: (name, fn) =>
   handle(name, async raw => …) } }` — внутри `r === undefined → null`,
   `JSON.parse(JSON.stringify(r))` (убирает undefined/NaN — иначе Orca отвергает ответ
   «answered with a non-JSON value»), чанкование если > MAX_ANSWER, ошибка если > MAX_TOTAL.
3. `ORCA = orca` — модульная переменная для хелперов вне activate (storage и т. п.).
4. Мультиплексный хендлер `'git'` с `ops[op]`; неизвестная op →
   `Object.assign(new Error(...), { code: 'invalid_params' })`.
5. `orca.commands.register(id, async () => '<строка-результат>')` — текст показывает Orca.
6. Первый `statusBar.update` сразу при активации.
7. `orca.events?.on?.('workspace.changed', …)` — опциональная цепочка (старые Orca без
   worker events); событие объявлено в манифесте `contributes.events: [{ on:
   'workspace.changed' }]`.
8. Поллеры: `setTimeout(poll, 15_000)` + `setInterval(poll, 3*60_000)`.

`deactivate` отсутствует, таймеры не очищаются. По `orca-worker.d.ts:118–122` `activate` —
default-экспорт, опциональный `export function deactivate()` ждётся до 2 с. **Для Sentry
`deactivate` с очисткой таймеров стоит добавить.**

Команды и status bar items объявлены в манифесте: `commands[]` (id + title),
`statusBarItems[]` (`id, text, icon, tooltip, command`) — `id` совпадает с `id` в
`statusBar.update`, `command` связывает клик с `commands.register(id)`.

## 2. HTTP-клиент `forgeApi` (1402–1474)

- `fetch(base + path, { method, headers: { ...auth, Accept, 'User-Agent': 'git-control',
  'Content-Type': 'application/json' (при body) }, body: JSON.stringify(body), signal:
  AbortSignal.timeout(60_000) })`. Внешний `NET_TIMEOUT = 110_000` — «panel requests time
  out at 120 s».
- Сетевая ошибка → `GitError(`${host} could not be reached: ${e.cause?.message ||
  e.message}`)`.
- `res.text()` → попытка `JSON.parse`, `json = null` при неудаче.
- 429/403 rate limit: по regex в `json.message` или `x-ratelimit-remaining === '0'`;
  reset из `x-ratelimit-reset`/`retry-after`; ошибка с `{ status, resetAt }`.
- 401/403: сброс кэша кредов; detail из `json.message | error_description | error.message
  | error`; `GitError` с `{ data: { kind: 'git-login-denied', status }, status }`.
- Прочие `!ok` (включая 404): detail из `message`, `error.message`, `errors[]`;
  `{ status, json }`. 404 обрабатывают вызывающие (`e.status !== 404`).
- Пагинация: Link header **не** парсится — только `per_page/page`.
  Для Sentry нужен парсер Link (`cursor`, `results="true|false"`).
- Memo: `cached(map, key, ms, fn)` — TTL в мс, кэширует promise, при reject удаляет,
  лимит 200 записей FIFO. Для списка — отдельный кэш с stale-while-revalidate и
  `orca.panels.post('reviews.changed', {})` при изменении.
- `class GitError extends Error { constructor(m) { super(m); this.code = 'action_failed' } }`.
  По `orca-worker.d.ts:43–45` брошенная ошибка с `code` из множества host error codes
  доходит до панели с этим кодом; остальные → `action_failed`. Доп. поле `data` доходит до
  панели (панель читает `e?.data?.kind`) — подтверждено только по коду, не по d.ts.

## 3. Опрос и уведомления `pollReviews` (5203–5263)

- Интервал `3*60_000` (env-override для тестов), первый запуск через 15 с.
- Guard: `if (busy || !orca.host.has('statusBar.update')) return`; `busy` сбрасывается в
  `finally`.
- «Новые»: `knownReviews` (url → timestamp) и `knownStates` — **модульные переменные в
  памяти, не storage**, стартуют `null`. Первый цикл только заполняет их — уведомлений нет.
  `FORGET_AFTER = 24h`: записи, не видимые в текущем ответе, сохраняются сутки, чтобы
  временный сбой не сделал всё «новым» снова.
- Настройка уведомлений читается **каждый цикл**: `settings.get({})` →
  `.settings.notifyPullRequests` ∈ `['off','involved','all']`, дефолт при ошибке.
- Условие: `known && notify !== 'off' && orca.host.has('notifications.show')`.
- Формат: `{ title, body }` — только два поля.
- Лимит: `for (const n of out.slice(0, 5)) await orca.host.call('notifications.show',
  n).catch(() => {})` — последовательно, ошибки глотаются.
- Ошибки цикла: `catch (e) { orca.log(`reviews poll: ${e.message}`) }`.
- `.catch` на `statusBar.update`: если `/consent|not enabled/i` → повтор через 10 с (Orca
  отказывает пока перезапускает плагин).
- Ручная команда: спиннер из Braille-символов в status bar каждые 120 мс, затем
  `panels.post('reviews.changed', {})`.

## 4. statusBar.update

- Элемент `{ id, text, tone: 'neutral'|'accent'|'warning', tooltip, visible }`.
- Дедупликация: `key = JSON.stringify(item)`; шлёт только если изменился **или** прошло
  > 60 с (Orca может потерять элементы при перезагрузке окна).
- Адаптивный интервал: 4 с пока меняется, иначе ×1.5 до 15 с; на `workspace.changed` сброс.
- Tooltip ≤ 256 символов — хелпер `barTip(lines, last)`: строки до 70 симв., «…and N
  more», финальная строка «Click to …».

## 5. settings и storage

- settings: всегда `(await orca.host.call('settings.get', {})).settings.<key>` — целиком
  объект, каждый раз при обращении, без кэша и без `onDidChange`; try/catch с дефолтом.
  Запись: `settings.set({ key, value })`.
- storage: `host.call('storage.get', { key })` → `.value ?? null`, guard
  `host.has('storage.get')`. Состояние опроса в storage **не** хранится.
- По `orca-services.d.ts:99–103` есть и объектный API `orca.settings.get()/set/onDidChange`
  — эталон его не использует.

## 6. Текущий workspace: `resolveFocused` (4940–4963)

1. `listWorkspaces` — кэш 10 с (пустой ответ не кэшируется — Orca ещё не готова); guard
   `host.has('workspace.list')`; элементы `{ id, path, name, branch, hostId: 'local' |
   'ssh:…' | 'runtime:…' }`.
2. `host.call('workspace.readContext', {})` → `{ terminals[], workspaceId, displayName,
   branch }`.
3. (git-специфика) по терминалам через CLI `orca terminal list --json` — для Sentry не нужно.
4. `workspaces.find(w => w.id === ctx.workspaceId)?.path`.
5. По `name === displayName && branch`, если ровно одно совпадение.
6. `lastRepo` — последний найденный, команды используют `focused || lastRepo`.

**Для Sentry достаточно шагов 1, 2, 4 (+5 опционально).**

Файл-маркер (`openGraphTab` 1199–1208): `P.join(top, TAB_FILE)`, `TAB_FILE = 'Git.control'`
(расширение lowercase — матчится case-sensitively), содержимое `JSON.stringify({…}) +
'\n'`; старые имена удаляются перед записью (macOS case-insensitive FS). Открытие:
локально `orca file open <file> --worktree path:<top> [--focus] --json` через CLI (парсинг
`res.ok`); на удалённом хосте `host.call('editor.open', { workspaceId, path })`. Ретрай
один раз через 400 мс. Маркер исключается через `.git/info/exclude` — без этого файл
попадёт в `git status` (для Sentry — решить отдельно: `.git/info/exclude` если есть `.git`).

## 7. Секреты

Эталон берёт токены из `git credential fill` (кэш 10 мин, сброс при 401, маскирование в
логе regex'ом `SECRET`, «never logged or sent to the panel»). `orca.secrets` не
используется. Для Sentry — `orca.secrets.get/set/delete(key)` (`orca-services.d.ts:105–109`,
capability `secrets:own`), принцип «токен не логируется и не уходит в панель» сохранить.

## 8. Логирование и ошибки

- `orca.log(string)` — единственный канал; 5 вызовов, все в `catch` фоновых циклов.
  `console.*` не используется.
- `process.on('unhandledRejection'|'uncaughtException')` отсутствует. Защита локальная:
  каждый поллер в try/catch/finally с busy-флагом; фоновые `host.call` с `.catch(() => {})`.
  Ошибки хендлеров панели не ловятся — Orca сама превращает throw в ответ-ошибку с `code`.

## Не найдено / не уверен

- `deactivate` и очистка таймеров — нет в эталоне; для Sentry добавить.
- Сериализация произвольных полей ошибки (`data`, `status`) — подтверждена только по коду
  панели, в d.ts задокументирован только `code`.
