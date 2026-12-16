#!/usr/bin/env node
// Проверка сообщения коммита (.claude/docs/process/commits.md). Вызывается хуком
// .githooks/commit-msg (git config core.hooksPath .githooks) и тестами.
//   node tools/check-commit-msg.mjs <файл-с-сообщением>
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const SUBJECT = /^(feat|bug|fix|docs|chore|refactor|test)(\((orc|lsdpl)-\d+\))?: \S.*$/
// `(?<!\.)\bclaude\b(?!\.md)`: упоминание модели запрещено, пути CLAUDE.md и .claude/ — нет
const AI_MARKERS = /co-authored-by|generated with|🤖|\banthropic\b|\bchatgpt\b|\bopenai\b|\bcopilot\b|(?<!\.)\bclaude\b(?!\.md)/i

/** @returns {string[]} ошибки; пустой массив — сообщение принято */
export function checkCommitMessage(text) {
  const lines = text
    .split(/\r?\n/)
    .filter((l) => !l.startsWith('#')) // комментарии git
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  const errors = []
  const subject = lines[0] ?? ''
  if (!subject.trim()) return ['empty message']
  if (!SUBJECT.test(subject)) errors.push(`subject must be "type(orc-N): action" or "type: action" (feat|bug|fix|docs|chore|refactor|test), got: ${subject}`)
  if (subject.length > 100) errors.push(`subject longer than 100 characters (${subject.length})`)
  if (lines.length > 1 && lines[1].trim() !== '') errors.push('blank line required between subject and body')
  for (const [i, line] of lines.entries()) {
    if (AI_MARKERS.test(line)) errors.push(`line ${i + 1}: AI attribution or trailer is forbidden: ${line.trim()}`)
  }
  return errors
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2]
  if (!file) {
    console.error('usage: check-commit-msg.mjs <file>')
    process.exit(2)
  }
  const errors = checkCommitMessage(readFileSync(file, 'utf8'))
  if (errors.length) {
    console.error('commit message rejected (.claude/docs/process/commits.md):')
    for (const e of errors) console.error(`  - ${e}`)
    process.exit(1)
  }
}
