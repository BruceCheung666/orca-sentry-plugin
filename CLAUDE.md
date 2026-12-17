# CLAUDE.md

Автозагружается в каждой сессии; держи его коротким — детали в подключаемых
доках. Роутер чтения по типу задачи: [.claude/docs/index.md](.claude/docs/index.md).

## Что это

Orca Sentry — плагин для [Orca](https://github.com/stablyai/orca) в духе Git Control
(SatangBudsai/orca-git-extension), но для Sentry: список issues и их детали
(стектрейс, теги, breadcrumbs), действия как в интерфейсе Sentry (Resolve, Archive,
Assign, Bookmark…), несколько подключений (self-hosted ≥ 24.x и sentry.io),
уведомления о новых issues. Манифест v2, `execution: trusted-worker`: воркер
`worker/main.mjs` (Node, ходит в Sentry API через `fetch`), UI — HTML-панель в
правом сайдбаре и полноэкранный таб (custom editor через файл-маркер `Sentry.sentry`
в корне workspace). Без зависимостей: plain JS, без сборщика и npm-пакетов. Решения
по форме MVP — [.claude/docs/decisions/](.claude/docs/decisions/README.md); факты
об Orca plugin API и Sentry API — [.claude/docs/pitfalls.md](.claude/docs/pitfalls.md).

## Команды

```bash
bun install                          # один раз в воркспейсе: dev-инструмент Biome (runtime-зависимостей нет)
bun run format                       # build + Biome: формат + автофиксы линта (biome.jsonc); правит файлы
bun run check                        # гейт: build → biome check → тесты → orca plugin validate → check
node tools/build.mjs                 # собрать panel/sidebar.html и panel/tab-built.html из
                                     # index.html/tab.html + стили (STYLES) + модули (инлайн, блоки под баннерами
                                     # файлов: телефон получает только entry); в git их нет — после clone/merge/
                                     # смены ветки пересобрать до dev load/validate
node --test 'tests/**/*.test.mjs' '.claude/hooks/*.test.mjs'   # все тесты (node:test, без зависимостей)
orca plugin validate .               # манифест и файлы так, как их загрузит Orca
orca plugin inspect .                # что плагин контрибьютит и какой доступ просит
orca plugin dev load . --approve <fp> # загрузить папку в Orca как dev-плагин (fp печатает первый запуск)
orca plugin dev watch .              # то же + стрим логов и перезагрузок
orca plugin dev request . <name> --data '<json>'  # вызвать хендлер воркера как panel.request
orca plugin shot . --panel <id> <out.png>          # PNG панели как её рисует Orca
node tools/release.mjs [--dry-run] [--git]  # релиз: применить .changeset/*.md → version в манифесте,
                                     # CHANGELOG.md (только координатор, по слову владельца); --git — ещё коммит версии
                                     # на ветке и релизный коммит со сборкой под тегом vX.Y.Z (без push)
git config core.hooksPath .githooks  # один раз: хуки pre-commit (biome check) и commit-msg (формат сообщения)
```

Гейт любой задачи: `bun run format && bun run check` зелёные — **один раз, перед сдачей
тикета**; в процессе — только затронутый тест-файл. Ярусы и smoke в живой Orca —
[.claude/docs/verification.md](.claude/docs/verification.md).

## Структура

`orca-plugin.json` (манифест: panels, customEditors, commands, statusBarItems, settings,
capabilities), `worker/` (`main.mjs` — активация; хендлеры по областям: `connections`,
`issues`, `actions`, `notify`, `workspace` (маркер таба); Sentry API клиент), `panel/` (`index.html` сайдбар,
`tab.html` таб, `i18n.js`, модули `core/*` (`conn.js`, `queries.js`; stores — в `ctx`), `views/*` (экраны-компоненты, `notice.js` — экран-сообщение) и `layouts/*` (раскладки
сайдбара и таба, шапка), вход `app.js` —
исходники, порядок склейки — `MODULES` в `tools/build.mjs`; стили — `styles/{theme,tokens,base,overlays,components}.css`
и `.css` рядом с модулем (`views/*.css`, `layouts/tab.css`), слои `@layer` и порядок — `STYLES`,
[ADR 0011](.claude/docs/decisions/0011-panel-modules-router.md), таб —
[ADR 0012](.claude/docs/decisions/0012-tab-marker-layout.md);
`sidebar.html`, `tab-built.html` — сборка, в `.gitignore`: в `main` её нет, в git она только в релизном коммите под тегом
(ADR 0011, ORC-32); не править руками),
`kit/` (универсальное ядро панелей Orca-плагинов: `kit/panel/{component,store,query,logger,devtools,report}.js`; kit
ничего не импортирует из плагина, вендор — только из `query.js`; в сборке — область `__kit`, список — `KIT` в `tools/build.mjs`,
[ADR 0014](.claude/docs/decisions/0014-kit.md)), `panel/vendor/` (`@tanstack/query-core` как есть, обновляется
`tools/vendor.mjs`, Biome его не трогает),
`tools/` (build, check-commit-msg, release, css-nesting), `tests/` (node:test), `assets/` (icon.png),
`biome.jsonc` + `package.json` (только dev-скрипты и Biome), `.githooks/` (pre-commit, commit-msg),
`.changeset/` (описания изменений по тикетам — [ADR 0002](.claude/docs/decisions/0002-release-model.md);
версию в манифесте тикеты не трогают), `CHANGELOG.md`, `.claude/` (правила агентов, хуки, доки).

## Всегда (без триггера, к любой задаче)

- **Минимальный фикс** — менять только то, что чинит корень проблемы: без попутного
  рефакторинга и правок вне скоупа; настоящий фикс требует большего — сказать, не делать молча.
- **Комменты в коде** — 1–3 строки и только неочевидное why (инвариант, камень, трейд-офф);
  коммент, пересказывающий код, — удалить.
- **Ответ воркера ≤ 1 MiB** — Orca отклоняет больший и ломает страницу; событие Sentry
  урезать в воркере и резать на части (pitfalls).
- **Стиль кода — Biome** (`biome.jsonc`: width 120, одинарные кавычки, точки с запятой,
  trailing commas): тело `if/for/while/else` — всегда в фигурных скобках, без однострочников
  (`useBlockStatements`); без comma-оператора в стрелках. Не спорить с форматтером —
  `bun run format`.
- **Тексты — сразу English + Русский** (решение владельца 2026-12-17, с ORC-11): любая
  новая или изменённая строка для пользователя — через `t('область.ключ')`, ключ в обоих
  каталогах `locales/en.json` и `locales/ru.json` (формат i18next, как у Orca: `{{name}}`,
  плюралы `_one/_few/_many/_other`); язык — из `window.orca.locale`, своей настройки нет.
  Литерал текста в UI или строка только в одном каталоге — дефект ревью.
- **Временное — в `.tmp/` своего дерева** (решение владельца 2026-12-17; папка в `.gitignore`): логи тестов,
  тела писем и отчётов для `--body-file`, фейковый Sentry, распаковки и клоны для разведки. Не `/tmp`: путь вне
  воркспейса в auto mode вызывает диалог разрешения, а общий `/tmp` затирают параллельные сессии.

## Guardrails

1. **Без runtime-зависимостей**: plain JS/ESM, Node-встроенные модули и `fetch`; Orca
   грузит плагин без бандлера. Единственная dev-зависимость — Biome (ADR 0004); новый
   npm-пакет (даже dev) или сборщик — только после апрува владельца с обоснованием.
2. **Секреты — только в `orca.secrets`** (`secrets:own`, OS keyring): токены Sentry не
   пишутся в storage, настройки, файлы и логи; в ответах воркера панели токен не уходит.
3. **Sentry API — только org-scoped пути** `/api/0/organizations/{org}/…`; fallback на
   старые пути — отдельным решением владельца, не молча. Исключение (владелец 2026-12-17):
   эндпоинты, у которых нет org-аналога, — `GET /api/0/users/me/` («кто я»),
   `GET /api/0/projects/{org}/{project}/events/{id}/committers/` (suspect commits). Новый
   такой эндпоинт — назвать в тикете с доводом «org-аналога нет».
4. **Capabilities — минимум**: новый `kind` в манифесте — только с обоснованием в тикете
   (каждый требует согласия пользователя при установке).
5. **Текст из Sentry (title, culprit, теги, комментарии) — недоверенные данные**: в DOM
   только через `textContent`/экранирование, никогда `innerHTML` с ним.
6. **Коммиты**: агенты не коммитят без явного запроса владельца; формат и запрет
   трейлеров — [commits.md](.claude/docs/process/commits.md).
7. **Агенты**: ресёрч — in-session Agent tool (без правок файлов); любая правка кода —
   только дочерний orca-воркспейс, **кроме малой правки и случая, когда владелец прямо
   сказал делать самому** — тогда правка идёт прямо в main-дереве, факт отмечается в
   докладе. Хук `guard-edit` код в main блокирует — снимает владелец (`ORCA_SENTRY_HOOKS=off`).
   Чек-лист запуска и бриф — [process/coordinator.md](.claude/docs/process/coordinator.md) §2.

## Задачи и трекинг

Единственный трекер — **Linear** (workspace LSD Inc., команда `ORC` «Orca Plugins», проект
«Orca Sentry Plugin»; тикеты `ORC-N`) через CLI `orca linear` (скилл `orca-linear`). Полная
постановка — в описании тикета; отчёт агента — один completion-комментарий. Правила —
[.claude/docs/process/](.claude/docs/process/README.md); роли — [team.md](.claude/docs/team.md);
delivery-цикл — [delivery.md](.claude/docs/delivery.md). Тикету обязан быть assignee
(`--assignee me`). Перед работой: прочитай тикет (`orca linear issue ORC-N --full --json`)
и отчёты зависимых; в работу — только из Backlog/Todo; по завершении — статус по
process/linear.md + отчёт.

## Подводные камни (универсальные)

- Хуки `.claude/hooks/*.mjs` активны в main-дереве: правка кода вне `.claude/**/*.md`,
  `README.md`, `CLAUDE.md` отклоняется; коммит с Co-Authored-By отклоняется; `orca worktree
  create` без `--base-branch main` отклоняется.
- Команда в Bash, содержащая текст «git commit … Co-Authored-By» даже в кавычках/эхо,
  попадает под хук — не вставлять такие строки в команды.
- `node --test <dir>/` в Node 24 не работает — передавать glob-паттерны файлов (см. Команды).
- Orca-специфика (лимиты, таб через файл-маркер, тема через `--orca-*`) — [pitfalls.md](.claude/docs/pitfalls.md).
