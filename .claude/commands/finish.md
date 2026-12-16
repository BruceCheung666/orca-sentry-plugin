# Сдача воркера (чек-лист)

Правила — `.claude/docs/process/worker.md` «Завершение и доклад». Коммит не делать;
Done не ставить.

1. **Гейт один раз на финальном состоянии**: `node tools/build.mjs && node --test
   'tests/**/*.test.mjs' '.claude/hooks/*.test.mjs' && orca plugin validate .` → лог в
   `/tmp/test-<tabId>.log`, в чат итог.
2. **Чистота**: временные файлы убраны; `git status --short` — только поставка
   (исходники + собранные `panel/*.html`).
3. **Отчёт** — файл в воркспейсе (например `.claude/REPORT.md`, в .gitignore): первый
   абзац — что сделано и результат гейта; `+++ ### Детали` — файлы, ограничения/отклонения,
   открытые вопросы. Проверить парность коллапсеров.
4. **Комментарий**: `orca linear comment add ORC-N --body-file <путь>` → readback
   `orca linear issue ORC-N --comments --json` (не обрезан; повторно `comment add` не делать).
5. **Статусы**: `orca linear status set ORC-N --to "In Review"`; `orca worktree set
   --worktree active --workspace-status in-review --comment "ORC-N: на ревью"`.
6. **Доклад координатору**: `orca orchestration send --to "<хендл из брифа>" --from <свой>
   --type status --subject "ORC-N: готово к ревью" --body "<первый абзац отчёта>"`. Нет
   живого координатора — продублировать текстом в сессии и сказать об этом.
7. Ждать ревью; правки после доклада допустимы (входят в ревью).

Аргументы пользователя: $ARGUMENTS
