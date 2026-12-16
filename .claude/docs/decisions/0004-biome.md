# 0004 — Biome: форматтер и линтер как часть сдачи работы

Дата: 2026-12-16. Решил: владелец («добавь форматтер, по типу Biome, как в Platform, чтобы
не делать правки; скрипт форматирования, тесты — пусть агенты это делают в рамках сдачи
работы»; ранее — «убери однострочные if/for, всегда блочная структура»).

## Контекст

Стиль кода проверялся ревью и правился руками. В Platform форматирование механическое
(Biome), inline-if ловит линтер. Guardrail 1 запрещал любые npm-пакеты; Orca грузит плагин
без бандлера, но dev-инструменты на runtime не влияют.

## Решение

1. **Biome 2.x — единственная dev-зависимость** (`package.json`, `devDependencies`;
   `bun install`; `node_modules/` в `.gitignore`, `bun.lock` коммитится). Runtime-зависимостей
   по-прежнему нет; `package.json` без `dependencies`.
2. **Конфиг `biome.jsonc`** — параметры формата как в Platform: width 120, отступ 2, одинарные
   кавычки, `semicolons: always`, `trailingCommas: all`, `arrowParentheses: always`; JSON не
   форматируется; `organizeImports` выключен. Linter: preset `recommended` +
   `style/useBlockStatements: error` (блочная форма `if/for/while/else` — решение владельца);
   `noImportantStyles` и `noDescendingSpecificity` выключены (CSS по компонентам,
   `!important` в `prefers-reduced-motion`).
3. **Скрипты**: `bun run format` (`biome check --write .`), `bun run check:format`,
   `bun run test`, `bun run build`, `bun run check` — единый гейт: build → biome → тесты →
   `orca plugin validate` → `orca plugin check`.
4. **Сдача работы**: воркер перед докладом выполняет `bun run format && bun run check`;
   pre-commit хук `.githooks/pre-commit` повторяет `biome check` — неформатированный код не
   коммитится. Координатор при приёмке не правит стиль руками.
5. Область: `worker/**`, `panel/**` (кроме собранных HTML), `tools/**`, `tests/**`,
   `.claude/hooks/**`.

## Отвергнуто

- Правка стиля руками/кодмодом по запросу — не масштабируется, конфликтует с воркерами.
- oxlint отдельно (как в Platform) — второй инструмент ради одного правила `curly`;
  у Biome есть `useBlockStatements` с автофиксом.

## Последствия

- Guardrail 1 переформулирован: «без runtime-зависимостей», Biome — исключение.
- Allow-лист `.claude/settings.json` должен разрешать `bun run *`, `bun install`,
  `bunx biome *` — добавляется владельцем (расширение прав агентов).
- Первая поправка существующего кода — этим же коммитом (`biome check --write --unsafe` +
  ручные правки comma-операторов и `[^]` в regex).
