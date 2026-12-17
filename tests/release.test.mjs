import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyRelease, planRelease, releaseBundle, releaseGit } from '../tools/release.mjs';

const SCRIPT = new URL('../tools/release.mjs', import.meta.url).pathname;
const NOW = new Date('2026-12-16T23:30:00Z');
const MANIFEST = `${JSON.stringify({ name: 'orca-sentry', version: '0.1.0', panels: [{ id: 'a', tags: ['x', 'y'] }] }, null, 2)}\n`;

function fixture(
  changesets,
  { changelog = '# Changelog\n\nСобирается `node tools/release.mjs` из `.changeset/`.\n' } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'release-test-'));
  mkdirSync(join(root, '.changeset'));
  writeFileSync(join(root, '.changeset', 'README.md'), '# Changesets\n');
  writeFileSync(join(root, 'orca-plugin.json'), MANIFEST);
  if (changelog !== null) {
    writeFileSync(join(root, 'CHANGELOG.md'), changelog);
  }
  for (const [name, content] of Object.entries(changesets)) {
    writeFileSync(join(root, '.changeset', name), content);
  }
  return root;
}

const cs = (level, text) => `---\nlevel: ${level}\n---\n\n${text}\n`;

function hashTree(root) {
  const h = createHash('sha256');
  for (const f of ['orca-plugin.json', 'CHANGELOG.md']) {
    h.update(readFileSync(join(root, f)));
  }
  for (const f of readdirSync(join(root, '.changeset')).sort()) {
    h.update(f).update(readFileSync(join(root, '.changeset', f)));
  }
  return h.digest('hex');
}

test('release: уровень релиза — максимум, бамп 0.1.0 по всем уровням', () => {
  const run = (files) => {
    const root = fixture(files);
    try {
      return planRelease({ root, now: NOW });
    } finally {
      rmSync(root, { recursive: true });
    }
  };
  assert.equal(run({ 'a.md': cs('patch', 'a') }).to, '0.1.1');
  assert.equal(run({ 'a.md': cs('patch', 'a'), 'b.md': cs('minor', 'b') }).to, '0.2.0');
  const plan = run({ 'a.md': cs('minor', 'a'), 'b.md': cs('major', 'b'), 'c.md': cs('patch', 'c') });
  assert.equal(plan.to, '1.0.0');
  assert.equal(plan.level, 'major');
  assert.equal(plan.from, '0.1.0');
  assert.deepEqual(
    plan.entries.map((e) => e.slug),
    ['a', 'b', 'c'],
  );
});

test('release: applyRelease — манифест, порядок секций в CHANGELOG, удаление changesets', () => {
  const root = fixture(
    {
      'orc-1-x.md': cs('minor', 'Первая строка\nвторая строка'),
      'orc-2-y.md': cs('patch', 'Фикс'),
    },
    { changelog: '# Changelog\n\nПояснение.\n\n## 0.1.0 — 2026-12-01\n\n- старое\n' },
  );
  try {
    const plan = planRelease({ root, now: NOW });
    assert.match(plan.changelog, /^## 0\.2\.0 — 2026-12-16\n/);
    applyRelease(plan, { root });

    const manifest = readFileSync(join(root, 'orca-plugin.json'), 'utf8');
    assert.equal(manifest, MANIFEST.replace('"0.1.0"', '"0.2.0"'));

    const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
    assert.equal(
      changelog,
      [
        '# Changelog',
        '',
        'Пояснение.',
        '',
        '## 0.2.0 — 2026-12-16',
        '',
        '- Первая строка',
        '  вторая строка',
        '- Фикс',
        '',
        '## 0.1.0 — 2026-12-01',
        '',
        '- старое',
        '',
      ].join('\n'),
    );

    assert.deepEqual(readdirSync(join(root, '.changeset')), ['README.md']);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('release: CHANGELOG без секций — секция добавляется в конец; файла нет — создаётся', () => {
  for (const changelog of ['# Changelog\n\nПояснение.\n', null]) {
    const root = fixture({ 'a.md': cs('patch', 'x') }, { changelog });
    try {
      applyRelease(planRelease({ root, now: NOW }), { root });
      const text = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
      assert.match(text, /^# Changelog\n/);
      assert.match(text, /\n## 0\.1\.1 — 2026-12-16\n\n- x\n$/);
    } finally {
      rmSync(root, { recursive: true });
    }
  }
});

test('release: --dry-run не меняет ни одного файла', () => {
  const root = fixture({ 'a.md': cs('minor', 'x') });
  try {
    const before = hashTree(root);
    const r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--root', root], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /0\.1\.0 -> 0\.2\.0 \(minor\)/);
    assert.match(r.stdout, /## 0\.2\.0 — \d{4}-\d{2}-\d{2}/);
    assert.equal(hashTree(root), before);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('release: CLI без --dry-run применяет релиз', () => {
  const root = fixture({ 'a.md': cs('patch', 'x') });
  try {
    const r = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(readFileSync(join(root, 'orca-plugin.json'), 'utf8')).version, '0.1.1');
    assert.equal(existsSync(join(root, '.changeset', 'a.md')), false);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('release: без changesets — ошибка и exit 1 «no changesets»', () => {
  const root = fixture({});
  try {
    assert.throws(() => planRelease({ root, now: NOW }), /no changesets/);
    const r = spawnSync(process.execPath, [SCRIPT, '--dry-run', '--root', root], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no changesets/);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('release: битый frontmatter, неизвестный уровень, пустой текст — ошибка с именем файла', () => {
  const cases = {
    'no-front.md': 'просто текст\n',
    'bad-level.md': cs('huge', 'x'),
    'no-level.md': '---\nfoo: bar\n---\n\nx\n',
    'empty.md': '---\nlevel: patch\n---\n\n',
  };
  for (const [name, content] of Object.entries(cases)) {
    const root = fixture({ 'ok.md': cs('patch', 'x'), [name]: content });
    try {
      assert.throws(
        () => planRelease({ root, now: NOW }),
        (err) => err.message.startsWith(`${name}:`),
        name,
      );
      const r = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(name));
    } finally {
      rmSync(root, { recursive: true });
    }
  }
});

test('release: неизвестный флаг — exit 2', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--nope'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

// Git-репо во временной папке .tmp/ воркспейса (не /tmp): настоящий git, подменены только сборка и orca-проверки.
const TMP = new URL('../.tmp/', import.meta.url).pathname;
const FAKE_BUILD = `import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const v = JSON.parse(readFileSync('orca-plugin.json', 'utf8')).version;
mkdirSync('panel', { recursive: true });
writeFileSync('panel/sidebar.html', 'sidebar ' + v);
writeFileSync('panel/tab-built.html', 'tab ' + v);
`;
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

function gitFixture() {
  mkdirSync(TMP, { recursive: true });
  const root = mkdtempSync(join(TMP, 'release-git-'));
  mkdirSync(join(root, 'tools'));
  writeFileSync(join(root, 'tools', 'build.mjs'), FAKE_BUILD);
  writeFileSync(join(root, '.gitignore'), 'panel/sidebar.html\npanel/tab-built.html\n');
  mkdirSync(join(root, '.changeset'));
  writeFileSync(join(root, '.changeset', 'README.md'), '# Changesets\n');
  writeFileSync(join(root, '.changeset', 'a.md'), cs('minor', 'Фича'));
  writeFileSync(join(root, 'orca-plugin.json'), MANIFEST);
  writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'test');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'config', 'tag.gpgsign', 'false');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  return root;
}

const NODE_BUILD = [process.execPath, 'tools/build.mjs'];
const CHECK_PAGES = [
  process.execPath,
  '-e',
  "for (const f of ['panel/sidebar.html', 'panel/tab-built.html']) require('node:fs').readFileSync(f)",
];

test('release --git: main — только коммит версии, тег на релизном коммите с обеими свежими страницами', () => {
  const root = gitFixture();
  try {
    const base = git(root, 'rev-parse', 'HEAD');
    const plan = planRelease({ root, now: NOW });
    const { sha, tag } = releaseGit(plan, { root, build: NODE_BUILD, checks: [CHECK_PAGES] });
    assert.equal(tag, 'v0.2.0');

    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.deepEqual(git(root, 'rev-list', `${base}..main`).split('\n').length, 1, 'на main один новый коммит');
    assert.equal(git(root, 'log', '-1', '--format=%s', 'main'), 'chore: release 0.2.0');
    assert.equal(git(root, 'status', '--porcelain'), '');
    const mainFiles = git(root, 'ls-tree', '-r', '--name-only', 'main').split('\n');
    assert.ok(!mainFiles.some((f) => f.startsWith('panel/')), 'страниц в main нет');

    assert.equal(git(root, 'rev-parse', `${tag}^{commit}`), sha);
    assert.equal(git(root, 'cat-file', '-t', tag), 'tag', 'аннотированный');
    assert.equal(git(root, 'rev-parse', `${sha}^`), git(root, 'rev-parse', 'main'), 'родитель — коммит версии');
    assert.equal(git(root, 'show', `${tag}:panel/sidebar.html`), 'sidebar 0.2.0');
    assert.equal(git(root, 'show', `${tag}:panel/tab-built.html`), 'tab 0.2.0');
    assert.equal(git(root, 'show', `${tag}:orca-plugin.json`).includes('"0.2.0"'), true);
    assert.equal(
      git(root, 'branch', '--contains', sha, '--format=%(refname:short)'),
      '',
      'ни одна ветка не содержит релизный коммит',
    );

    assert.equal(
      readFileSync(join(root, 'panel', 'sidebar.html'), 'utf8'),
      'sidebar 0.2.0',
      'сборка для dev осталась на диске',
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('release --git: проверка релизного коммита упала — тега нет, ветка на коммите версии, сборка на диске', () => {
  const root = gitFixture();
  try {
    const plan = planRelease({ root, now: NOW });
    const failing = [process.execPath, '-e', 'process.exit(3)'];
    assert.throws(() => releaseGit(plan, { root, build: NODE_BUILD, checks: [failing] }));
    assert.equal(git(root, 'tag', '--list'), '');
    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.equal(git(root, 'log', '-1', '--format=%s', 'main'), 'chore: release 0.2.0');
    assert.equal(readFileSync(join(root, 'panel', 'tab-built.html'), 'utf8'), 'tab 0.2.0');
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('release --git: сборка не создала страницу — релизный коммит не принимается', () => {
  const root = gitFixture();
  try {
    const noop = [process.execPath, '-e', ''];
    assert.throws(() => releaseBundle({ root, to: '0.1.0', build: noop, checks: [] }));
    assert.equal(git(root, 'tag', '--list'), '');
    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'main');
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('release --git: грязное дерево, существующий тег, detached HEAD — отказ до любых правок', () => {
  const root = gitFixture();
  try {
    const plan = planRelease({ root, now: NOW });
    const opts = { root, build: NODE_BUILD, checks: [] };
    writeFileSync(join(root, 'stray.txt'), 'x');
    assert.throws(() => releaseGit(plan, opts), /не чистое/);
    rmSync(join(root, 'stray.txt'));

    git(root, 'tag', 'v0.2.0');
    assert.throws(() => releaseGit(plan, opts), /уже есть/);
    git(root, 'tag', '-d', 'v0.2.0');

    git(root, 'switch', '-q', '--detach');
    assert.throws(() => releaseGit(plan, opts));
    git(root, 'switch', '-q', 'main');

    assert.equal(JSON.parse(readFileSync(join(root, 'orca-plugin.json'), 'utf8')).version, '0.1.0');
    assert.equal(git(root, 'rev-list', '--count', 'main'), '1');
  } finally {
    rmSync(root, { recursive: true });
  }
});
