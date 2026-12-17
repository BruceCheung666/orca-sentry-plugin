# Orca Sentry

Плагин для [Orca](https://github.com/stablyai/orca): issues Sentry в правом сайдбаре и
в полноэкранном табе — список, стектрейс, теги, breadcrumbs, действия как в Sentry
(Resolve, Archive, Assign, Bookmark), несколько подключений (self-hosted и sentry.io),
уведомления о новых issues.

Статус: в разработке (MVP). Решения по форме — `.claude/docs/decisions/`, правила
работы агентов — `CLAUDE.md` и `.claude/docs/`.

## Разработка

Без зависимостей: plain JS (ESM), Node ≥ 22 для тестов, сборщика и `package.json` нет.

- `orca-plugin.json` — манифест v2 (`trusted-worker`): панель `sentry`, status bar,
  команда `openTab`, настройка `notifyNewIssues`.
- `worker/main.mjs` — воркер: `activate(orca)` / `deactivate()`; хендлеры панели
  регистрируются через обёртку из `worker/chunk.mjs` (ответ — plain JSON, больше
  960 KiB — частями через `answer.part`); имена хендлеров — `worker/protocol.mjs`.
- `panel/index.html`, `app.js`, стили (`styles/`, `views/*.css`, `layouts/tab.css`) — исходники панели;
  `panel/sidebar.html`, `panel/tab-built.html` — результат `node tools/build.mjs` (CSS/JS и протокол инлайнятся), руками
  не править; в git их нет (в `.gitignore`), в репозиторий они попадают только в релизном коммите под тегом.

## Установка

Ставьте плагин **с тега релиза** (`vX.Y.Z`): Orca берёт файлы коммита без сборки, а собранные страницы панели лежат
только в релизном коммите. `orca plugin install owner/repo` из `main` не сработает — страниц панели там нет. Для
разработки — `bun install && node tools/build.mjs`, затем `orca plugin dev load .`.

```bash
node tools/build.mjs                                   # собрать панели
node --test 'tests/**/*.test.mjs' '.claude/hooks/*.test.mjs'
orca plugin validate . && orca plugin check .
orca plugin dev load . --approve <fingerprint>         # загрузить в Orca как dev-плагин
orca plugin dev request . ping                         # → { ok: true, version }
orca plugin shot local.orca-sentry --panel sentry --theme light --json
orca plugin logs local.orca-sentry
git config core.hooksPath .githooks                    # хук формата коммитов
```
