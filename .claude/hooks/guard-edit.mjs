import * as Path from 'node:path';
import { ALLOW, isMain, mainTreeRoot, runHook } from './lib.mjs';

/**
 * PreToolUse Edit/Write/NotebookEdit: in the main tree only process docs are allowed
 * (guardrail "code is edited by a worker in a child orca workspace"). In a workspace and outside
 * the repository — no restrictions.
 */

const ALLOWED_ROOT_FILES = new Set(['README.md', 'AGENTS.md', 'CLAUDE.md']);

export function isAllowedInMain(relPath) {
  if (ALLOWED_ROOT_FILES.has(relPath)) {
    return true;
  }
  return relPath.startsWith('.claude/') && relPath.endsWith('.md');
}

export function decideEdit(input, resolveMainRoot = mainTreeRoot) {
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (typeof target !== 'string' || target === '') {
    return ALLOW;
  }
  const absolute = Path.resolve(input.cwd ?? process.cwd(), target);
  const root = resolveMainRoot(absolute);
  if (root === undefined) {
    return ALLOW;
  }
  const relPath = Path.relative(root, absolute);
  if (relPath.startsWith('..') || isAllowedInMain(relPath)) {
    return ALLOW;
  }
  return {
    kind: 'deny',
    reason:
      `Editing ${relPath} in the main tree is forbidden: code is edited by a worker in a child orca workspace ` +
      '(.claude/docs/process/coordinator.md §2). In main only .claude/**/*.md, README.md, AGENTS.md, CLAUDE.md are allowed. ' +
      'A small edit or a direct "do it yourself" from the owner: ORCA_SENTRY_HOOKS=off.',
  };
}

if (isMain(import.meta.url)) {
  await runHook((input) => decideEdit(input));
}
