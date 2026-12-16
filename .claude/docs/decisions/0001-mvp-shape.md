# 0001 — Форма MVP Sentry-плагина

Дата: 2026-12-16. Решил: владелец (пикер в сессии координатора) на основе проверки
Orca plugin API, схемы манифеста v2, кода Git Control и docs.sentry.io
([../pitfalls.md](../pitfalls.md)).

## Контекст

Нужен плагин Orca для Sentry «в духе Git Control»: смотреть issues и детали, нажимать
кнопки как в Sentry, несколько подключений. Открытые вопросы были: что значит
«триггерить», какой Sentry, форма UI, где хранить токены.

## Решения

1. **«Триггерить» = действия над issue** кнопками как в Sentry: Resolve (now / in
   next release), Archive (until escalating / forever / на срок), Unresolve, Assign
   (me / участник / команда), Bookmark, Open in Sentry. Отправка тестовых событий
   через DSN и запуск AI-агента по issue — **не MVP** (кандидаты этапа 3).
2. **Sentry — self-hosted ≥ 24.x** как основной кейс (у владельца self-hosted, org
   `sentry`); sentry.io и регионы поддерживаются вводом URL хоста. Только org-scoped
   пути API; fallback на старые — отдельным решением.
3. **UI — HTML (`ui: html`), не `components`**: сайдбар-панель (список, быстрые
   действия) + полноэкранный таб (custom editor для `.sentry`) для стектрейсов и
   деталей. Таб открывается через **файл-маркер `Sentry.sentry` в корне workspace**,
   добавленный в `.git/info/exclude` (приём Git Control). Владелец согласен на этот
   приём. Исходники `panel/index.html`, `panel/tab.html`, `style.css`, `app.js`;
   build инлайнит CSS/JS в `sidebar.html`/`tab-built.html` для web-клиента.
4. **Токены — в `orca.secrets`** (`secrets:own`, OS keyring), по ключу
   `token:<connectionId>`; список подключений (`name`, `url`, `org`) — в
   `orca.storage`. Не через `git credential`, не через `security`.
5. **Уведомления о новых issues** — в MVP: воркер живёт постоянно благодаря
   `statusBarItems`, опрашивает `issues/?query=is:unresolved&sort=new` раз в ~3 минуты
   по активному подключению, шлёт `notifications.show` (до 5 за цикл), настройка
   `notifyNewIssues` (all / off) в `contributes.settings`. Образец — опрос MR/PR в
   Git Control.
6. **Без зависимостей**: plain JS, Node-встроенные модули, `fetch`; эталон Git Control
   тоже без зависимостей.

## Этапы

- **MVP**: подключения (список, проверка, переключатель), список issues (title,
  culprit, shortId, count/users, sparkline, lastSeen, assignee; поиск, фильтры
  project/environment/period/sort, пагинация cursor), карточка issue (стектрейс
  с in-app развёрнутыми кадрами и context-строками, теги, breadcrumbs, prev/next
  событие), действия из п. 1, уведомления из п. 5, status bar «Sentry».
- **Этап 2**: привязка workspace → проект Sentry; клик по кадру открывает файл
  (`editor.open`); массовые действия; комментарии (`notes`); счётчик в status bar;
  уведомления о regressed.
- **Этап 3**: Fix with AI (`llmFormat` → `agent.launch` с промптом), релизы, merge,
  тестовое событие через DSN, crons.

## Последствия

- Capabilities MVP: `workspace:read`, `workspace:write` (editor.open), `notifications:
  show`, `storage:own`, `secrets:own`, `settings:own`. `agent:launch` — только с
  этапом 3.
- `engines.orca >= 1.4.248` (statusBarItems, workspace:write).
- Событие Sentry урезается в воркере + разбиение ответа на части (лимит 1 MiB).
