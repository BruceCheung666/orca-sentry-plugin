import * as ChildProcess from 'node:child_process';
import * as Fs from 'node:fs';
import * as Path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Shared part of the Claude Code PreToolUse hooks (ported from Platform, LSDPL-594):
 * input parsing, the kill switch, deny/warn decisions. Decisions are pure functions of
 * the input, so tests run on fixtures without launching claude.
 */

/** @typedef {{ cwd?: string, tool_name?: string, tool_input?: Record<string, unknown> }} HookInput */
/** @typedef {{ kind: 'allow' } | { kind: 'deny', reason: string } | { kind: 'warn', message: string }} Decision */

/** @type {Decision} */
export const ALLOW = { kind: 'allow' };

/** Owner's kill switch: ORCA_SENTRY_HOOKS=off (env; manual work in the main tree). */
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

/** Hook script entry point: stdin → decision → stdout. A hook failure does not block work. */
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

/** The script was run directly (`node guard-x.mjs`), not imported by a test. */
export function isMain(importMetaUrl) {
  return !!process.argv[1] && importMetaUrl === pathToFileURL(process.argv[1]).href;
}

/**
 * The main tree is a working copy whose git-dir equals the common-dir (an orca workspace
 * has its git-dir in `.git/worktrees/<name>`). A path outside the repository is not the main tree.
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
