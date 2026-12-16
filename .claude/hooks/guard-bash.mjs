import { ALLOW, isMain, runHook } from './lib.mjs';

/**
 * PreToolUse Bash: механические запреты вместо правил в тексте — трейлер
 * Co-Authored-By в коммите и `orca worktree create` без `--base-branch main`.
 */

const GIT_COMMIT = /\bgit\b[^\n;&|]*\bcommit\b/;
const ORCA_WORKTREE_CREATE = /\borca\s+worktree\s+create\b/;
const BASE_BRANCH_MAIN = /--base-branch(?:\s+|=)['"]?main['"]?(?=\s|$)/;

export function decideBash(input) {
  const command = input.tool_input?.command;
  if (typeof command !== 'string') {
    return ALLOW;
  }
  if (GIT_COMMIT.test(command) && /co-authored-by/i.test(command)) {
    return {
      kind: 'deny',
      reason:
        'Коммит с трейлером Co-Authored-By запрещён (.claude/docs/process/commits.md): убери трейлер и любые ' +
        'атрибуционные строки из сообщения. Ручная работа владельца: ORCA_SENTRY_HOOKS=off.',
    };
  }
  if (ORCA_WORKTREE_CREATE.test(command) && !BASE_BRANCH_MAIN.test(command)) {
    return {
      kind: 'deny',
      reason:
        'orca worktree create без --base-branch main запрещён: без флага база — tracking-реф origin/main, ' +
        'который отстаёт от локального main (пуш — по слову владельца). Добавь --base-branch main.',
    };
  }
  return ALLOW;
}

if (isMain(import.meta.url)) {
  await runHook(decideBash);
}
