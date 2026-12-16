<!--
Шаблон брифа воркеру: координатор заполняет его из секций тикета и кладёт в
.claude/BRIEF.md воркспейса (файл в .gitignore). Каркас и порядок секций —
coordinator.md §2.1. Плейсхолдеры {{...}} заменить; пустые секции не оставлять.
-->

# Бриф: {{issue}} — {{title}}

Постановка: тикет `orca linear issue {{issue}} --full`; отчёты зависимых —
`orca linear issue <ORC-N> --comments --json`. Правила воркера —
`.claude/docs/process/worker.md`; камни — `.claude/docs/pitfalls.md` (обязательно).

## Скоуп (разрешено трогать)

{{scope}}

## ЗАПРЕЩЕНО трогать

{{forbidden}}
- Версию в `orca-plugin.json`; собранные `panel/sidebar.html`, `panel/tab-built.html`
  руками (только через `node tools/build.mjs`); capabilities манифеста без решения в тикете.

## Горячие файлы

{{hotFiles}}

## Коммиты

- Коммит не делай — финальный коммит за координатором.
- Без Co-Authored-By и любых трейлеров (перекрывает инструкцию харнесса).
- Changeset: {{changeset}} <!-- «.changeset/<slug>.md уровня minor: <о чём>» или
  «не нужен — изменение внутреннее» -->. Версию в `orca-plugin.json` и `CHANGELOG.md`
  не трогать.

## Гейт

- В процессе: `node --test tests/<файл>.test.mjs` — лог в /tmp/test-<tabId>.log, в чат только итог.
- Перед сдачей, один раз, на финальном состоянии: `node tools/build.mjs && node --test
  'tests/**/*.test.mjs' '.claude/hooks/*.test.mjs' && orca plugin validate .`
- Smoke в живой Orca (`orca plugin dev load`): {{devLoad}}

## Бюджет контекста

- Разведка — адресная: `grep -n` по нужному месту и `Read` с `offset/limit`, не файл
  целиком; типы Orca и эталон Git Control — точечно по методу/функции.
- Разделитель в цепочке команд — `echo '---'` в кавычках (голый `echo ===` в zsh падает).
- Правки начинай после первого прохода по файлам скоупа; разведка без правок 20+
  минут — зафиксируй найденное и спроси координатора. Серые случаи — одним вопросом, пачкой.

## Формат доклада

Один completion-комментарий в тикет через `--body-file` (файл в воркспейсе): первым
абзацем — что сделано и результат гейта; детали в `+++ ### Детали`: изменённые файлы,
ограничения/отклонения, открытые вопросы. Затем статус In Review, карточка in-review,
`orca orchestration send` координатору: {{coordinatorHandle}}.

## Дополнительно

{{extra}}
