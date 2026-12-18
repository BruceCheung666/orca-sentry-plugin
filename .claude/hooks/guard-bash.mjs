import { ALLOW, isMain, runHook } from './lib.mjs';

/**
 * PreToolUse Bash: mechanical bans instead of rules in prose — the
 * Co-Authored-By trailer in a commit and `orca worktree create` without `--base-branch main`.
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
        'A commit with a Co-Authored-By trailer is forbidden (.claude/docs/process/commits.md): remove the trailer and any ' +
        'attribution lines from the message. Owner manual work: ORCA_SENTRY_HOOKS=off.',
    };
  }
  if (ORCA_WORKTREE_CREATE.test(command) && !BASE_BRANCH_MAIN.test(command)) {
    return {
      kind: 'deny',
      reason:
        'orca worktree create without --base-branch main is forbidden: without the flag the base is the origin/main tracking ref, ' +
        'which lags behind the local main (push — only when the owner says so). Add --base-branch main.',
    };
  }
  return ALLOW;
}

if (isMain(import.meta.url)) {
  await runHook(decideBash);
}
