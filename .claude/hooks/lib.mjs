import * as ChildProcess from 'node:child_process';
import * as Fs from 'node:fs';
import * as Path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Общая часть PreToolUse-хуков Claude Code (перенос из Platform, LSDPL-594):
 * разбор входа, выключатель, решения deny/warn. Решения — чистые функции от
 * входа, чтобы тесты шли на фикстурах без запуска claude.
 */

/** @typedef {{ cwd?: string, tool_name?: string, tool_input?: Record<string, unknown> }} HookInput */
/** @typedef {{ kind: 'allow' } | { kind: 'deny', reason: string } | { kind: 'warn', message: string }} Decision */

/** @type {Decision} */
export const ALLOW = { kind: 'allow' };

/** Выключатель владельца: ORCA_SENTRY_HOOKS=off (env; ручная работа в main-дереве). */
export function hooksDisabled(env = process.env) {
  const value = env.ORCA_SENTRY_HOOKS?.trim().toLowerCase();
  return value === 'off' || value === '0' || value === 'false';
}

/** @param {Decision} decision */
export function emit(decision) {
  if (decision.kind === 'deny') {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: decision.reason,
        },
      }),
    );
  } else if (decision.kind === 'warn') {
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: decision.message } }),
    );
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Точка входа hook-скрипта: stdin → решение → stdout. Сбой хука не блокирует работу. */
export async function runHook(decide) {
  if (hooksDisabled()) {
    return;
  }
  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    return;
  }
  emit(decide(input));
}

/** Скрипт запущен напрямую (`node guard-x.mjs`), а не импортирован тестом. */
export function isMain(importMetaUrl) {
  return !!process.argv[1] && importMetaUrl === pathToFileURL(process.argv[1]).href;
}

/**
 * Main-дерево — рабочая копия, чей git-dir совпадает с common-dir (у orca-воркспейса
 * git-dir лежит в `.git/worktrees/<имя>`). Путь вне репозитория main-деревом не считается.
 */
export function mainTreeRoot(path) {
  let dir = Path.resolve(path);
  while (!Fs.existsSync(dir)) {
    const parent = Path.dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
  if (!Fs.statSync(dir).isDirectory()) {
    dir = Path.dirname(dir);
  }
  const out = ChildProcess.spawnSync(
    'git',
    ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'],
    {
      cwd: dir,
      encoding: 'utf8',
    },
  );
  if (out.status !== 0) {
    return undefined;
  }
  const [toplevel, gitDir, commonDir] = out.stdout.trim().split('\n');
  if (!toplevel || !gitDir || !commonDir) {
    return undefined;
  }
  const common = Path.resolve(dir, commonDir);
  return Fs.realpathSync(gitDir) === Fs.realpathSync(common) ? toplevel : undefined;
}
