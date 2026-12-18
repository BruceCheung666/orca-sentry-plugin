# 0004 — Biome: formatter and linter as part of handing in work

Date: 2026-12-16. Decided by: the owner ("add a formatter, like Biome, as in Platform, so that
no edits are needed; a formatting script, tests — let the agents do this as part of handing in
the work"; earlier — "remove one-line if/for, always a block structure").

## Context

Code style was checked by review and fixed by hand. In Platform formatting is mechanical
(Biome), and the linter catches inline-if. Guardrail 1 forbade any npm packages; Orca loads the plugin
without a bundler, but dev tools do not affect runtime.

## Decision

1. **Biome 2.x is the only dev dependency** (`package.json`, `devDependencies`;
   `bun install`; `node_modules/` in `.gitignore`, `bun.lock` is committed). There are still
   no runtime dependencies; `package.json` has no `dependencies`.
2. **Config `biome.jsonc`** — format parameters as in Platform: width 120, indent 2, single
   quotes, `semicolons: always`, `trailingCommas: all`, `arrowParentheses: always`; JSON is not
   formatted; `organizeImports` is off. Linter: the `recommended` preset +
   `style/useBlockStatements: error` (block form of `if/for/while/else` — an owner decision);
   `noImportantStyles` and `noDescendingSpecificity` are off (CSS by component,
   `!important` in `prefers-reduced-motion`).
3. **Scripts**: `bun run format` (`biome check --write .`), `bun run check:format`,
   `bun run test`, `bun run build`, `bun run check` — a single gate: build → biome → tests →
   `orca plugin validate` → `orca plugin check`.
4. **Handing in work**: before reporting, the worker runs `bun run format && bun run check`;
   the pre-commit hook `.githooks/pre-commit` repeats `biome check` — unformatted code is not
   committed. The coordinator does not fix style by hand at acceptance.
5. Scope: `worker/**`, `panel/**` (except built HTML), `tools/**`, `tests/**`,
   `.claude/hooks/**`.

## Rejected

- Fixing style by hand/codemod on request — does not scale, conflicts with workers.
- oxlint separately (as in Platform) — a second tool for a single `curly` rule;
  Biome has `useBlockStatements` with an autofix.

## Consequences

- Guardrail 1 is reworded: "no runtime dependencies", Biome is an exception.
- The allow list in `.claude/settings.json` must allow `bun run *`, `bun install`,
  `bunx biome *` — added by the owner (an extension of agent permissions).
- The first fix of the existing code — in the same commit (`biome check --write --unsafe` +
  manual fixes of comma operators and `[^]` in regex).
