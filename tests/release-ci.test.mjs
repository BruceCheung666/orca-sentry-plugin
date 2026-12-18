import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { plan, publish, releaseNotes } from '../tools/release-ci.mjs';
import { preflightBundle } from '../tools/release.mjs';

const SCRIPT = new URL('../tools/release-ci.mjs', import.meta.url).pathname;
// Temporary repos live in the workspace's .tmp/ (not /tmp); a local bare repo plays the GitHub remote. Only the build is faked.
const TMP = new URL('../.tmp/', import.meta.url).pathname;
const FAKE_BUILD = `import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const v = JSON.parse(readFileSync('orca-plugin.json', 'utf8')).version;
mkdirSync('panel', { recursive: true });
writeFileSync('panel/sidebar.html', 'sidebar ' + v);
writeFileSync('panel/tab-built.html', 'tab ' + v);
`;
const CHANGELOG = '# Changelog\n\n## 0.2.0 — 2026-12-16\n\n- Feature\n  more\n\n## 0.1.0 — 2026-12-01\n\n- Old\n';
const BOT = 'github-actions[bot]';

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

function fixture({ changelog = CHANGELOG, build = FAKE_BUILD } = {}) {
  mkdirSync(TMP, { recursive: true });
  const dir = mkdtempSync(join(TMP, 'release-ci-'));
  const remote = join(dir, 'remote.git');
  const root = join(dir, 'work');
  mkdirSync(root);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  git(root, 'init', '-q', '-b', 'main');
  for (const [k, v] of [
    ['user.name', BOT],
    ['user.email', '41898282+github-actions[bot]@users.noreply.github.com'],
    ['commit.gpgsign', 'false'],
    ['tag.gpgsign', 'false'],
  ]) {
    git(root, 'config', k, v);
  }
  mkdirSync(join(root, 'tools'));
  writeFileSync(join(root, 'tools', 'build.mjs'), build);
  writeFileSync(join(root, '.gitignore'), 'panel/sidebar.html\npanel/tab-built.html\n');
  writeFileSync(join(root, 'orca-plugin.json'), `${JSON.stringify({ name: 'x', version: '0.2.0' }, null, 2)}\n`);
  writeFileSync(join(root, 'CHANGELOG.md'), changelog);
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'release: v0.2.0');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'push', '-q', 'origin', 'main');
  const rgit = (...args) => git(remote, ...args);
  return { dir, root, remote, rgit, cleanup: () => rmSync(dir, { recursive: true }) };
}

/** A stand-in for `gh`: records the created releases. */
function fakeGh({ failCreate = 0 } = {}) {
  const state = { releases: new Map(), failCreate };
  return {
    state,
    releaseExists: (tag) => state.releases.has(tag),
    createRelease: (tag, notes) => {
      if (state.failCreate > 0) {
        state.failCreate--;
        throw new Error('gh release create: boom');
      }
      state.releases.set(tag, notes);
    },
  };
}

test('releaseNotes: the section of the version up to the next heading; missing or empty — an error', () => {
  assert.equal(releaseNotes(CHANGELOG, '0.2.0'), '- Feature\n  more\n');
  assert.equal(releaseNotes(CHANGELOG, '0.1.0'), '- Old\n');
  assert.throws(() => releaseNotes(CHANGELOG, '0.3.0'), /no section "## 0\.3\.0"/);
  assert.throws(() => releaseNotes('## 0.2.0 — d\n\n## 0.1.0 — d\n\n- x\n', '0.2.0'), /empty/);
  // `## 0.2.0` must not match 0.2.01 or 10.2.0
  assert.throws(() => releaseNotes('## 0.2.01 — d\n\n- x\n## 10.2.0 — d\n\n- y\n', '0.2.0'), /no section/);
});

test('publish: no tag yet — the annotated bot tag on the build commit is pushed alone, main is untouched, the Release is made', () => {
  const f = fixture();
  try {
    const head = git(f.root, 'rev-parse', 'HEAD');
    const gh = fakeGh();
    assert.equal(plan({ root: f.root, ...gh }).action, 'tag');
    const res = publish({ root: f.root, ...gh });
    assert.equal(res.action, 'tag');

    assert.equal(f.rgit('cat-file', '-t', 'refs/tags/v0.2.0'), 'tag', 'annotated, on the remote');
    const sha = f.rgit('rev-parse', 'refs/tags/v0.2.0^{commit}');
    assert.equal(sha, res.commit);
    assert.equal(f.rgit('rev-parse', `${sha}^`), head, 'the parent is the pushed main commit');
    assert.equal(f.rgit('rev-parse', 'main'), head, 'main on the remote did not move');
    assert.equal(git(f.root, 'rev-parse', 'main'), head, 'local main did not move');
    assert.equal(
      f.rgit('for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/tags'),
      'refs/heads/main\nrefs/tags/v0.2.0',
    );
    assert.equal(f.rgit('show', 'v0.2.0:panel/sidebar.html'), 'sidebar 0.2.0');
    assert.equal(f.rgit('show', 'v0.2.0:panel/tab-built.html'), 'tab 0.2.0');
    assert.equal(f.rgit('for-each-ref', '--format=%(taggername)', 'refs/tags/v0.2.0'), BOT);
    assert.equal(f.rgit('log', '-1', '--format=%an|%cn', sha), `${BOT}|${BOT}`);

    assert.equal(gh.state.releases.get('v0.2.0'), '- Feature\n  more\n');
  } finally {
    f.cleanup();
  }
});

test('publish: the build commit has the same tree as the local preflight commit (the same pages, the same content)', () => {
  const f = fixture();
  try {
    const trial = preflightBundle({ root: f.root, to: '0.2.0', checks: [] });
    publish({ root: f.root, ...fakeGh() });
    assert.equal(f.rgit('rev-parse', 'v0.2.0^{tree}'), git(f.root, 'rev-parse', `${trial.sha}^{tree}`));
    assert.equal(f.rgit('log', '-1', '--format=%s', 'v0.2.0'), 'release: bundle v0.2.0');
  } finally {
    f.cleanup();
  }
});

test('publish: a rerun after a green run is a no-op (no push, no second Release)', () => {
  const f = fixture();
  try {
    const gh = fakeGh();
    publish({ root: f.root, ...gh });
    const tagSha = f.rgit('rev-parse', 'refs/tags/v0.2.0');
    git(f.root, 'switch', '-q', 'main');

    assert.equal(plan({ root: f.root, ...gh }).action, 'none');
    const again = publish({ root: f.root, ...gh, createRelease: () => assert.fail('no second Release') });
    assert.equal(again.action, 'none');
    assert.equal(f.rgit('rev-parse', 'refs/tags/v0.2.0'), tagSha, 'the tag did not move');
  } finally {
    f.cleanup();
  }
});

test('publish: a failed Release creation — the rerun sees the tag on the same commit and only creates the Release', () => {
  const f = fixture();
  try {
    const gh = fakeGh({ failCreate: 1 });
    assert.throws(() => publish({ root: f.root, ...gh }), /boom/);
    const tagSha = f.rgit('rev-parse', 'refs/tags/v0.2.0');
    assert.equal(gh.state.releases.size, 0);

    assert.equal(plan({ root: f.root, ...gh }).action, 'release');
    const res = publish({ root: f.root, ...gh });
    assert.equal(res.action, 'release');
    assert.equal(gh.state.releases.size, 1);
    assert.equal(f.rgit('rev-parse', 'refs/tags/v0.2.0'), tagSha, 'the tag was not remade');
  } finally {
    f.cleanup();
  }
});

test('plan: a later push to main with the same version (tag already there) does nothing', () => {
  const f = fixture();
  try {
    const gh = fakeGh();
    publish({ root: f.root, ...gh });
    git(f.root, 'switch', '-q', 'main');
    writeFileSync(join(f.root, 'later.txt'), 'x');
    git(f.root, 'add', '.');
    git(f.root, 'commit', '-q', '-m', 'feat: later');
    git(f.root, 'push', '-q', 'origin', 'main');
    assert.equal(plan({ root: f.root, ...gh }).action, 'none');
    assert.equal(publish({ root: f.root, ...gh }).action, 'none');
  } finally {
    f.cleanup();
  }
});

test('plan: the tag exists on a commit outside the history of HEAD — an error, the remote tag is not touched', () => {
  const f = fixture();
  try {
    const base = git(f.root, 'rev-parse', 'HEAD');
    // Two commits on a side branch from the same parent chain: the tag sits on the second one, its parent is not in main.
    git(f.root, 'switch', '-q', '-c', 'other');
    for (const n of ['a', 'b']) {
      writeFileSync(join(f.root, `${n}.txt`), n);
      git(f.root, 'add', '.');
      git(f.root, 'commit', '-q', '-m', n);
    }
    git(f.root, 'tag', '-a', 'v0.2.0', '-m', 'foreign');
    git(f.root, 'push', '-q', 'origin', 'refs/tags/v0.2.0');
    const foreign = f.rgit('rev-parse', 'refs/tags/v0.2.0');
    git(f.root, 'switch', '-q', 'main');
    git(f.root, 'branch', '-q', '-D', 'other');
    git(f.root, 'tag', '-d', 'v0.2.0');
    assert.equal(git(f.root, 'rev-parse', 'HEAD'), base);

    const gh = fakeGh();
    assert.throws(() => plan({ root: f.root, ...gh }), /not in the history of HEAD/);
    assert.throws(() => publish({ root: f.root, ...gh }), /not in the history of HEAD/);
    assert.equal(f.rgit('rev-parse', 'refs/tags/v0.2.0'), foreign);
    assert.equal(gh.state.releases.size, 0);
  } finally {
    f.cleanup();
  }
});

test('plan: a tag on a root commit (no parent) is refused, not trusted', () => {
  const f = fixture();
  try {
    git(f.root, 'tag', 'v0.2.0', git(f.root, 'rev-list', '--max-parents=0', 'HEAD'));
    git(f.root, 'push', '-q', 'origin', 'refs/tags/v0.2.0');
    git(f.root, 'tag', '-d', 'v0.2.0');
    assert.throws(() => plan({ root: f.root, ...fakeGh() }), /no parent/);
  } finally {
    f.cleanup();
  }
});

test('publish: CHANGELOG has no section of the version — an error before anything is built or tagged', () => {
  const f = fixture({ changelog: '# Changelog\n\n## 0.1.0 — 2026-12-01\n\n- Old\n' });
  try {
    const gh = fakeGh();
    assert.throws(() => plan({ root: f.root, ...gh }), /no section "## 0\.2\.0"/);
    assert.throws(() => publish({ root: f.root, ...gh }), /no section/);
    assert.equal(f.rgit('tag', '--list'), '');
    assert.equal(git(f.root, 'tag', '--list'), '');
    assert.equal(gh.state.releases.size, 0);
  } finally {
    f.cleanup();
  }
});

test('publish: the build makes no pages — no tag anywhere, no Release', () => {
  const f = fixture({ build: '' });
  try {
    const gh = fakeGh();
    assert.throws(() => publish({ root: f.root, ...gh }), /panel\/sidebar\.html/);
    assert.equal(f.rgit('tag', '--list'), '');
    assert.equal(git(f.root, 'tag', '--list'), '');
    assert.equal(gh.state.releases.size, 0);
  } finally {
    f.cleanup();
  }
});

test('publish: a tag that appeared on the remote after the plan is not overwritten (the push is not forced)', () => {
  const f = fixture();
  try {
    const gh = fakeGh();
    // Another run pushes the tag after our plan() but before our push: the committed build script makes the remote tag, then builds.
    writeFileSync(
      join(f.root, 'tools', 'race.mjs'),
      `import { execFileSync } from 'node:child_process';
execFileSync('git', ['--git-dir', ${JSON.stringify(f.remote)}, 'tag', 'v0.2.0', 'main']);
await import('./build.mjs');
`,
    );
    git(f.root, 'add', '.');
    git(f.root, 'commit', '-q', '-m', 'race');
    git(f.root, 'push', '-q', 'origin', 'main');
    const racing = [process.execPath, 'tools/race.mjs'];
    assert.throws(() => publish({ root: f.root, ...gh, build: racing }), /rejected|already exists/);
    assert.equal(gh.state.releases.size, 0);
    assert.equal(
      f.rgit('rev-parse', 'refs/tags/v0.2.0'),
      f.rgit('rev-parse', 'main'),
      'the remote tag is the foreign one',
    );
  } finally {
    f.cleanup();
  }
});

test('release-ci: unknown command or extra argument — exit 2', () => {
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'nope'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'plan', '--force'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status, 2);
});
