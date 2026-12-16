import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decideAgentBash } from './guard-agent-bash.mjs';
import { decideBash } from './guard-bash.mjs';
import { decideEdit, isAllowedInMain } from './guard-edit.mjs';
import { hooksDisabled } from './lib.mjs';

const bash = (command) => ({ tool_input: { command } });
const edit = (file_path, cwd = '/repo') => ({ cwd, tool_input: { file_path } });
const inMain = () => '/repo';
const notMain = () => undefined;

test('lib: выключатель ORCA_SENTRY_HOOKS', () => {
  assert.equal(hooksDisabled({}), false);
  assert.equal(hooksDisabled({ ORCA_SENTRY_HOOKS: 'off' }), true);
  assert.equal(hooksDisabled({ ORCA_SENTRY_HOOKS: '0' }), true);
  assert.equal(hooksDisabled({ ORCA_SENTRY_HOOKS: 'on' }), false);
});

test('guard-edit: в main разрешены только доки процесса', () => {
  assert.equal(isAllowedInMain('CLAUDE.md'), true);
  assert.equal(isAllowedInMain('.claude/docs/process/worker.md'), true);
  assert.equal(isAllowedInMain('.claude/hooks/lib.mjs'), false);
  assert.equal(isAllowedInMain('worker/main.mjs'), false);
  assert.equal(decideEdit(edit('/repo/worker/main.mjs'), inMain).kind, 'deny');
  assert.equal(decideEdit(edit('/repo/.claude/docs/pitfalls.md'), inMain).kind, 'allow');
  assert.equal(decideEdit(edit('/repo/worker/main.mjs'), notMain).kind, 'allow', 'воркспейс — без ограничений');
  assert.equal(decideEdit(edit('/tmp/x.txt'), inMain).kind, 'allow', 'вне репозитория — без ограничений');
  assert.equal(decideEdit({ tool_input: {} }, inMain).kind, 'allow');
});

test('guard-bash: трейлер Co-Authored-By в коммите — deny', () => {
  assert.equal(decideBash(bash('git commit -m "feat: x" -m "Co-Authored-By: Claude <a@b>"')).kind, 'deny');
  assert.equal(decideBash(bash('git commit -m "feat(orc-3): add panel"')).kind, 'allow');
  assert.equal(decideBash(bash('git log --grep co-authored-by')).kind, 'allow', 'не коммит');
});

test('guard-bash: orca worktree create требует --base-branch main', () => {
  assert.equal(decideBash(bash('orca worktree create --linear-issue ORC-3 --agent claude')).kind, 'deny');
  assert.equal(
    decideBash(bash('orca worktree create --linear-issue ORC-3 --base-branch main --setup skip')).kind,
    'allow',
  );
  assert.equal(decideBash(bash('orca worktree create --base-branch=main')).kind, 'allow');
  assert.equal(decideBash(bash('orca worktree list')).kind, 'allow');
});

test('guard-agent-bash: read-only allowlist', () => {
  assert.equal(decideAgentBash(bash('rg -n "panels.handle" worker/')).kind, 'allow');
  assert.equal(decideAgentBash(bash('git log --oneline -20')).kind, 'allow');
  assert.equal(decideAgentBash(bash('orca linear issue ORC-3 --full --json')).kind, 'allow');
  assert.equal(decideAgentBash(bash('echo hi > /tmp/x')).kind, 'deny', 'перенаправление — запись');
  assert.equal(decideAgentBash(bash('find . -name "*.mjs" -delete')).kind, 'deny');
  assert.equal(decideAgentBash(bash('node tools/build.mjs')).kind, 'deny');
  assert.equal(decideAgentBash(bash('orca linear status set ORC-3 --to Done')).kind, 'deny');
  assert.equal(decideAgentBash(bash('git commit -m x')).kind, 'deny');
});
