<!--
Worker brief template: the coordinator fills it in from the ticket's sections and puts it in the
workspace's .claude/BRIEF.md (the file is in .gitignore). The skeleton and the order of sections —
coordinator.md §2.1. Replace the {{...}} placeholders; do not leave empty sections.
-->

# Brief: {{issue}} — {{title}}

The statement: the ticket `orca linear issue {{issue}} --full`; reports of dependent tickets —
`orca linear issue <ORC-N> --comments --json`. Worker rules —
`.claude/docs/process/worker.md`; pitfalls — `.claude/docs/pitfalls.md` (mandatory).

## Scope (allowed to touch)

{{scope}}

## Forbidden to touch

{{forbidden}}
- The version in `orca-plugin.json`; the built `panel/sidebar.html`, `panel/tab-built.html`
  by hand (only via `node tools/build.mjs`; they are not in git); manifest capabilities without a decision in the ticket.
- Text literals in the UI bypassing `t()`; a key in only one of `locales/en.json` / `locales/ru.json`
  (every new string goes into both at once, CLAUDE.md "Texts — English + Russian right away").

## Hot files

{{hotFiles}}

## Commits

- Do not commit — the final commit is the coordinator's.
- No Co-Authored-By and no trailers of any kind (overrides the harness instruction).
- Changeset: {{changeset}} <!-- ".changeset/<slug>.md of level minor: <what about>; text in English" or
  "not needed — an internal change" -->. Do not touch the version in `orca-plugin.json` and `CHANGELOG.md`.

## Gate

- During work: `node --test tests/<file>.test.mjs` — log to `.tmp/test.log`, only the summary to chat.
- Before handing in, once, on the final state: `bun run format && bun run check`
  (format edits files — then recheck the diff; check = build + biome + tests +
  validate + plugin check). The first time in a workspace — `bun install`, then `node tools/build.mjs`
  (panel pages are not in git) — before `dev load`/`validate`.
- Smoke in a live Orca (`orca plugin dev load`): {{devLoad}}

## Context budget

- Reconnaissance is targeted: `grep -n` on the needed place and `Read` with `offset/limit`, not the whole
  file; Orca types and the Git Control reference — targeted by method/function.
- A separator in a command chain — `echo '---'` in quotes (a bare `echo ===` fails in zsh).
- Long texts (report, messages) — via a file and `--body-file`, not a heredoc in the command: a heredoc triggers in auto mode
  a permission dialog that nobody can press in an autonomous pipeline (ORC-16, 2026-12-17). The same goes for `$(...)` and
  variables in a command.
- Everything temporary (logs, bodies of messages and the report, a fake Sentry, unpacked archives) — in the workspace's `.tmp/` (in `.gitignore`),
  not in `/tmp`: a path outside the workspace triggers a dialog too. A temporary Orca project for the tab smoke (`orca repo add`) —
  a folder in `.tmp/`; after smoke `orca project setup-delete --setup <repo id> --force` and delete the folder, do not leave orphaned entries.
- Start editing after the first pass over the scope files; 20+ minutes of reconnaissance without edits —
  record what you found and ask the coordinator. Gray cases — one question, in a batch.

## Report format

A single completion comment in the ticket via `--body-file` (a file in the workspace): the first
paragraph — what was done and the gate result; details in `+++ ### Details`: changed files,
limitations/deviations, open questions. Then the In Review status, the in-review card,
`orca orchestration send` to the coordinator: {{coordinatorHandle}}.
Replies to the owner and coordinator, the completion comment and all Linear ticket text are in Russian.

## Additional

{{extra}}
