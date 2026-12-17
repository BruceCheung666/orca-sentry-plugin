# 0010 — Действия над issue: одна точка мутации, оптимизм с откатом

Дата: 2026-12-17. Решил: воркер ORC-7 (техническое решение в рамках тикета; контракт `issues.update` и таблица
маппинга действий заморожены в тикете).

## Контекст

`PUT organizations/{org}/issues/` без `id` в query применяет апдейт ко всем issues по фильтру — одна ошибка в сборке
запроса массово меняет данные владельца. PUT отвечает только применёнными полями, а контракт обещает
`updated: [<issue как в issues.get>]`. Действие меняет строку списка и карточку в двух панелях (сайдбар и таб).

## Решение

1. **Воркер** — `worker/actions.mjs` (`registerActions`): `issues.update`, `members.list`, `teams.list`, `users.me`.
   Вход проверяется **до** `resolveConnection` и сети: `ids` — непустой массив числовых id групп (≤ 25, дубли
   схлопываются), `patch` — только поля контракта со строгими значениями (`status` resolved|unresolved|ignored,
   `substatus` archived_until_escalating|archived_forever, `statusDetails` только `inNextRelease: true` или
   `ignoreDuration` в минутах, `assignedTo` `user:<id>|team:<id>|''`, булевы `isBookmarked/hasSeen`); прочее
   (`merge`, `discard`, `priority`…) — ошибка, не тихий пропуск. Сочетания согласуются: `substatus` — только при
   `ignored`, `inNextRelease` — только при `resolved`, `ignoreDuration` — только при `ignored` без `substatus`. Ошибка входа — `code` и `errorCode` `invalid_params`
   (host-код Orca доходит до панели как есть).
2. После успешного PUT — событие `issues.changed { ids, connectionId }` и перечитывание каждой issue (`GET issues/{id}/`, по 4
   параллельно) в формат `issues.get`. Сбой перечитывания не отменяет успешный PUT: issue просто нет в `updated`.
3. Справочники Assign кэшируются 5 мин по `kind|id|url|org`. `members.list` пропускает приглашённых без аккаунта
   (`user: null`). `users.me` — путь `users/me/` вне org (так в тикете и research §5): 403 `user-required` /
   «requires a user» → `null`, прочие ошибки — ошибка. Панель не спрашивает его у `tokenKind` integration/org и там же
   скрывает Bookmark и Mark as seen (per-user у Sentry).
4. **Панель** — patch строят только `actions.<name>(ids, arg)`; `updateIssues` снимает снимок полей действия у всех
   копий issue (строка списка, карточка), применяет оптимистичное состояние, на ответ сливает в строку только поля
   действия (в `issues.get` нет `level/stats` строки), карточку заменяет целиком. Ошибка — откат и `toast(errText)`;
   на 403 — плюс подсказка `scopeHint('event:write')`; на таймаут — не откат, а перечитывание `issues.get` (PUT мог
   дойти). Пока по id идёт действие, новое не принимается, кнопки и пункты меню неактивны (двойной клик по Resolve
   иначе послал бы и Unresolve). `connectionId` фиксируется при рисовании кнопки/меню и передаётся третьим аргументом
   `actions.<name>(ids, arg, connectionId)`; сменили подключение, пока открыт confirm или меню, — PUT не уходит,
   ответ и откат применяются только к копиям того же подключения.
5. `issues.changed` чужого подключения панель пропускает; своего PUT — игнорирует (id помечаются до запроса, 60 с): иначе Resolve сразу убрал
   бы строку из `is:unresolved`. Чужое (другая панель) — перечитать затронутые строки и карточку через `issues.get`
   (≤ 10). Решённая/архивная строка до рефреша списка — зачёркнута со статусом.
6. `menu()` получил `title` у пункта и `opts.search` (поле фильтра сверху); подменю Archive и Assign — новое меню на
   том же якоре. Archive forever — через `confirmBox()`.

## Последствия

Новое действие — строка в `actions` панели и, если нужно новое поле PUT, правка whitelist `checkPatch` и теста;
массовые действия потребуют снять потолок 25 id и перечитывание по одному (Sentry принимает до 1000 id).
