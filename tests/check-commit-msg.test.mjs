import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCommitMessage } from '../tools/check-commit-msg.mjs';

test('commit-msg: принимает формат type(orc-N): action с телом', () => {
  assert.deepEqual(checkCommitMessage('feat(orc-3): add issues list\n\n- list, search, filters\n'), []);
  assert.deepEqual(checkCommitMessage('docs: adapt agent process from platform'), []);
  assert.deepEqual(checkCommitMessage('bug(lsdpl-12): x'), [], 'старый скоуп платформы допустим');
  assert.deepEqual(
    checkCommitMessage('docs: add CLAUDE.md\n\n- CLAUDE.md and .claude/docs'),
    [],
    'имя файла CLAUDE.md — не маркер ИИ',
  );
});

test('commit-msg: отклоняет неверный префикс, длину, отсутствие пустой строки, трейлеры ИИ', () => {
  assert.ok(checkCommitMessage('Add panel').length);
  assert.ok(checkCommitMessage('feat(ORC-3): x').length, 'скоуп строчными');
  assert.ok(checkCommitMessage(`feat: ${'x'.repeat(100)}`).length);
  assert.ok(checkCommitMessage('feat: x\nbody without blank line').length);
  assert.ok(checkCommitMessage('feat: x\n\nCo-Authored-By: Claude Code <noreply@anthropic.com>').length);
  assert.ok(checkCommitMessage('feat: x\n\n🤖 Generated with Claude Code').length);
  assert.ok(checkCommitMessage('feat: x\n\nwritten by claude').length);
  assert.deepEqual(checkCommitMessage('# comment only\n'), ['empty message']);
});
