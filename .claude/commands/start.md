# Запуск воркера (чек-лист координатора)

Скрипта запуска пока нет — шаги вручную, строго по порядку; пропуск шага —
незавершённый запуск. Подробности — `.claude/docs/process/coordinator.md` §2.

1. **Дубли** (§2.6): `orca worktree list`, `orca terminal list`, `git branch -a | grep -i
   orc-N`, статус/assignee тикета. Дубль → стоп, спросить владельца.
2. **Модель** — по правилу владельца (2026-12-17), если не названа в команде: opus — сложное
   или требующее особой внимательности; sonnet — обычное или большое, но не сложное; haiku —
   рефакторинг, фиксы, простое, но большое. Выбор и причина — одной строкой в отчёте.
3. **Воркспейс**: `orca worktree create --linear-issue ORC-N --setup skip --base-branch main`
   (без `--agent`). Сверить `git log -1` воркспейса с main.
4. **Статусы**: `orca worktree set --worktree path:<путь> --workspace-status in-progress
   --comment "ORC-N: старт"`; `orca linear status set ORC-N --to "In Progress"`;
   эпик-родитель из Todo/Backlog → In Progress.
5. **Бриф**: заполнить `.claude/templates/brief.md` из секций тикета → записать в
   `<путь>/.claude/BRIEF.md`. Явно: скоуп, запреты, можно ли `dev load`, хендл координатора.
6. **Агент**: `orca terminal create --worktree path:<путь> --title "агент: ORC-N" --command
   "claude --permission-mode auto [--model '<полный id>']"` → `orca terminal
   wait --terminal <handle> --for tui-idle` → `orca terminal send --terminal <handle> --text
   "Прочитай .claude/BRIEF.md и начинай работу по ORC-N." --enter` → `terminal read`:
   текст появился как user-ход.
7. **Мониторинг** (§2.2): фоновый `orca terminal wait … --for tui-idle --timeout-ms 570000`
   + session-крон 3–5 мин (inbox, `git diff --stat`, reflog). Тайтл своей вкладки
   `Куратор: ORC-N` — только при двух источниках своего хендла (§2.5).

Аргументы пользователя: $ARGUMENTS
