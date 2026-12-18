import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCommitMessage } from '../tools/check-commit-msg.mjs';

test('commit-msg: accepts the type(orc-N): action format with a body', () => {
  assert.deepEqual(checkCommitMessage('feat(orc-3): add issues list\n\n- list, search, filters\n'), []);
  assert.deepEqual(checkCommitMessage('docs: adapt agent process from platform'), []);
  assert.deepEqual(checkCommitMessage('release: v1.0.0'), []);
  assert.deepEqual(checkCommitMessage('release: bundle v1.0.0'), []);
  assert.deepEqual(checkCommitMessage('bug(lsdpl-12): x'), [], 'the old platform scope is allowed');
  assert.deepEqual(
    checkCommitMessage('docs: add CLAUDE.md\n\n- CLAUDE.md and .claude/docs'),
    [],
    'the CLAUDE.md file name is not an AI marker',
  );
});

test('commit-msg: rejects a wrong prefix, length, a missing blank line, AI trailers', () => {
  assert.ok(checkCommitMessage('Add panel').length);
  assert.ok(checkCommitMessage('feat(ORC-3): x').length, 'scope in lowercase');
  assert.ok(checkCommitMessage(`feat: ${'x'.repeat(100)}`).length);
  assert.ok(checkCommitMessage('feat: x\nbody without blank line').length);
  assert.ok(checkCommitMessage('feat: x\n\nCo-Authored-By: Claude Code <noreply@anthropic.com>').length);
  assert.ok(checkCommitMessage('feat: x\n\n🤖 Generated with Claude Code').length);
  assert.ok(checkCommitMessage('feat: x\n\nwritten by claude').length);
  assert.ok(checkCommitMessage('deploy: x').length, 'unknown type');
  assert.deepEqual(checkCommitMessage('# comment only\n'), ['empty message']);
});
