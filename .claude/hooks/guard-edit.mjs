import * as Path from 'node:path';
import { ALLOW, isMain, mainTreeRoot, runHook } from './lib.mjs';

/**
 * PreToolUse Edit/Write/NotebookEdit: в main-дереве разрешены только доки процесса
 * (guardrail «код правит воркер в дочернем orca-воркспейсе»). В воркспейсе и вне
 * репозитория — без ограничений.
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
      `Правка ${relPath} в main-дереве запрещена: код правит воркер в дочернем orca-воркспейсе ` +
      '(.claude/docs/process/coordinator.md §2). В main разрешены только .claude/**/*.md, README.md, AGENTS.md, CLAUDE.md. ' +
      'Малая правка или прямое «сделай сам» владельца: ORCA_SENTRY_HOOKS=off.',
  };
}

if (isMain(import.meta.url)) {
  await runHook((input) => decideEdit(input));
}
