import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// No YAML parser without dependencies: guardrails of release.yml are checked as text (the syntax itself — a manual `ruby -ryaml`).
const read = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
const release = read('release.yml');
const code = release
  .split('\n')
  .filter((l) => !l.trimStart().startsWith('#'))
  .join('\n');

test('release.yml: the only trigger is a push to main — no tag trigger, no manual dispatch', () => {
  assert.match(code, /^on:\n {2}push:\n {4}branches: \[main\]\n\n/m);
  assert.doesNotMatch(code, /tags:|workflow_dispatch|pull_request|schedule/);
});

test('release.yml: read by default, write only in the publish job, no secrets besides GITHUB_TOKEN', () => {
  assert.match(code, /^permissions:\n {2}contents: read\n/m);
  assert.equal(code.match(/contents: write/g).length, 1);
  const publish = code.slice(code.indexOf('\n  publish:'));
  assert.ok(publish.includes('contents: write'), 'write is in the publish job');
  assert.deepEqual([...new Set(code.match(/secrets\.\w+/g))], ['secrets.GITHUB_TOKEN']);
  assert.doesNotMatch(code, /id-token|pull-requests|actions: write/);
});

test('release.yml: one release at a time, never cancelled', () => {
  assert.match(code, /^concurrency:\n {2}group: release\n {2}cancel-in-progress: false\n/m);
});

test('release.yml: the checks run before publish, only when a tag is to be made', () => {
  assert.match(code, /publish:\n {4}needs: verify\n {4}if: needs\.verify\.outputs\.action != 'none'/);
  const verify = code.slice(code.indexOf('\n  verify:'), code.indexOf('\n  publish:'));
  assert.match(verify, /bun run check:ci/);
  assert.ok(verify.indexOf('release-ci.mjs plan') < verify.indexOf('check:ci'), 'plan first');
  assert.ok(!code.slice(code.indexOf('\n  publish:')).includes('check:ci'));
});

test('release.yml: the bot identity is set before publishing; the tag is pushed only by the script, never by a workflow command', () => {
  const publish = code.slice(code.indexOf('\n  publish:'));
  assert.ok(publish.indexOf("git config user.name 'github-actions[bot]'") < publish.indexOf('release-ci.mjs publish'));
  assert.ok(publish.includes('41898282+github-actions[bot]@users.noreply.github.com'));
  assert.doesNotMatch(code, /git push|--tags|--force|--mirror|gh release create/);
});

test('release.yml: actions are pinned the same way as in check.yml; the full history is fetched', () => {
  const pins = (text) => [...new Set(text.match(/uses: [^\s]+/g))];
  const known = pins(read('check.yml'));
  for (const u of pins(code)) {
    assert.ok(known.includes(u), `${u} is not used (at this version) in check.yml`);
  }
  assert.equal(code.match(/fetch-depth: 0/g).length, 2);
  // verify has no write token on disk; publish needs it to push the tag
  const verify = code.slice(code.indexOf('\n  verify:'), code.indexOf('\n  publish:'));
  assert.match(verify, /persist-credentials: false/);
});
