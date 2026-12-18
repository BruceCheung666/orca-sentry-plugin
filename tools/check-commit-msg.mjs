#!/usr/bin/env node
// Commit message check per .claude/docs/process/commits.md.
// Called by the .githooks/commit-msg hook (after `git config core.hooksPath .githooks`)
// and by tests:
//   node tools/check-commit-msg.mjs <message-file>
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const TYPES = ['feat', 'bug', 'fix', 'docs', 'chore', 'refactor', 'test', 'release'];
const SCOPES = ['orc', 'lsdpl']; // lsdpl — the old Platform scope, allowed

// "type(orc-N): action" or "type: action"
const SUBJECT = new RegExp(`^(${TYPES.join('|')})(\\((${SCOPES.join('|')})-\\d+\\))?: \\S.*$`);
const SUBJECT_MAX = 100;

// Mentioning the model/tool is forbidden; the CLAUDE.md and .claude/ paths are not,
// so for claude — `(?<!\.)\bclaude\b(?!\.md)`.
const AI_MARKERS = new RegExp(
  [
    'co-authored-by',
    'generated with',
    '🤖',
    '\\banthropic\\b',
    '\\bchatgpt\\b',
    '\\bopenai\\b',
    '\\bcopilot\\b',
    '(?<!\\.)\\bclaude\\b(?!\\.md)',
  ].join('|'),
  'i',
);

/** @returns {string[]} errors; an empty array means the message is accepted */
export function checkCommitMessage(text) {
  const lines = text.split(/\r?\n/).filter((line) => !line.startsWith('#')); // git comments
  while (lines.length && !lines[lines.length - 1].trim()) {
    lines.pop();
  }

  const subject = lines[0] ?? '';
  if (!subject.trim()) {
    return ['empty message'];
  }

  const errors = [];
  if (!SUBJECT.test(subject)) {
    errors.push(`subject must be "type(orc-N): action" or "type: action" (${TYPES.join('|')}), got: ${subject}`);
  }
  if (subject.length > SUBJECT_MAX) {
    errors.push(`subject longer than ${SUBJECT_MAX} characters (${subject.length})`);
  }
  if (lines.length > 1 && lines[1].trim() !== '') {
    errors.push('blank line required between subject and body');
  }
  for (const [i, line] of lines.entries()) {
    if (AI_MARKERS.test(line)) {
      errors.push(`line ${i + 1}: AI attribution or trailer is forbidden: ${line.trim()}`);
    }
  }
  return errors;
}

// --- CLI -------------------------------------------------------------------

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: check-commit-msg.mjs <file>');
    process.exit(2);
  }
  const errors = checkCommitMessage(readFileSync(file, 'utf8'));
  if (errors.length) {
    console.error('commit message rejected (.claude/docs/process/commits.md):');
    for (const error of errors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }
}
