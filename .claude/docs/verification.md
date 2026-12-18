# Verification — проверки и гейты

Ярусы: в процессе — точечно; перед сдачей — полный гейт один раз; при приёмке —
гейт в main-дереве после ff-мержа; smoke в живой Orca — когда менялись UI,
манифест или контракт панель ↔ воркер.

## Ярус 1 — в процессе (воркер)

- Затронутый тест-файл: `node --test tests/<файл>.test.mjs > .tmp/test.log
  2>&1; tail -n 15 .tmp/test.log` (`.tmp/` воркспейса — в `.gitignore`).
- Страниц панели в git нет (ORC-32): в воркспейсе после `bun install` и после правки `panel/*` — `node tools/build.mjs`
  перед `dev load`/`validate`/`shot` (`bun run check` и `format` собирают сами).
- Хендлер воркера без UI — `orca plugin dev request . <name> --data '<json>'` (нужен
  загруженный dev-плагин; одна dev-папка на ключ — [process/workspaces.md](process/workspaces.md)).

## Ярус 2 — полный гейт (перед сдачей и при приёмке)

```bash
bun run format          # build + Biome: формат + автофиксы линта (biome.jsonc); правит файлы
bun run check           # = build → biome check → тесты → orca plugin validate → orca plugin check
orca plugin inspect .   # глазами: capabilities не выросли без решения в тикете
```

В GitHub Actions (`check.yml`) три отдельных job: `lint` (biome), `test`, `build` (сборка страниц + артефакт `panel-pages`);
`bun run check:ci` (build → biome → тесты) остаётся агрегатом для `release.yml`. Orca CLI в Actions нет, `orca plugin validate`/`check` только локально.
`bun run check` — единая команда гейта (ADR 0004); первый запуск в воркспейсе — `bun install`
(ставит только `@biomejs/biome`, runtime-зависимостей у плагина нет). Pre-commit хук
`.githooks/pre-commit` повторяет `biome check` — коммит с неформатированным кодом не пройдёт.

Зелёный гейт в воркспейсе ≠ зелёный в main: приёмка повторяет гейт в main-дереве
после ff-мержа ([process/coordinator.md](process/coordinator.md) §3.2).

## Ярус 3 — smoke в живой Orca

Когда тикет менял манифест, панель, таб или контракт запросов:

1. `node tools/build.mjs`, затем `orca plugin dev load <папка> --approve <fp>` (fp печатает первый запуск; новые
   capabilities требуют нового одобрения — его даёт владелец).
2. `orca plugin open <ключ> --panel sentry` — панель открылась, тема (светлая/тёмная)
   применилась, нет ошибок в `orca plugin logs <ключ>`.
3. Сценарий тикета руками или `orca plugin shot` для визуальной проверки.
4. `orca plugin dev inspect` — DevTools панели при странностях.

Временный проект для таба (папка с маркером `Sentry.sentry`, фейковый Sentry, снимки): папка — в `.tmp/` своего
воркспейса, не в `/tmp`; `orca repo add` на неё — только если без этого таб не открыть. После smoke — `orca project setup-delete
--setup <id репо> --force` (id — из `orca repo list`) и удалить папку; `repo hide` недостаточно — скрытые проекты
всё равно видны в списках владельца (так остались 6 записей после ORC-15…20, 2026-12-17).

Что гейт **не доказывает**: поведение на реальном Sentry (нужно подключение с
токеном — у воркера его нет, координатор/владелец проверяет на своём), лимит
1 MiB на реальных событиях со стектрейсами (проверять на самом «толстом» issue
подключения), web-клиент Orca на телефоне (инлайн build'а — единственная защита).

## Красный прогон

Перед диагностикой проверить: чужой параллельный прогон (`ps aux | grep "node
--test"`), устаревшая база воркспейса (`git log -1` против main), несобранная или
несвежая сборка панели (`node tools/build.mjs`). Фикс теста начинать только когда шум исключён; файл из скоупа обязан
пройти и соло, и в полном прогоне.
