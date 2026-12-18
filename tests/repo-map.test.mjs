import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { SentryError } from '../worker/errors.mjs';
import activate, { deactivate } from '../worker/main.mjs';
import { REQUESTS } from '../worker/protocol.mjs';
import {
  CACHE_TTL_MS,
  createRepoMap,
  ERROR_TTL_MS,
  gitConfigPath,
  MAX_PAGES,
  matchWorkspace,
  normalizeRemote,
  parseRemotes,
  parseRemoteUrls,
  readRemoteKey,
  readRemoteKeys,
} from '../worker/repo-map.mjs';
import { startFakeSentry } from './helpers/fake-sentry.mjs';

const TOKEN = 'sntryu_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const SECRET = 'ghp_RemoteSecret123';

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-sentry-repo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// ---------- URL normalisation ----------

test('normalizeRemote: https / ssh / scp-like / credentials / .git / uppercase → host/owner/name', () => {
  const same = 'github.com/Acme/Web';
  for (const url of [
    'https://github.com/Acme/Web',
    'https://github.com/Acme/Web.git',
    'https://github.com/Acme/Web/',
    'https://github.com/Acme/Web.git/',
    'HTTPS://GitHub.COM/Acme/Web.git',
    `https://${SECRET}:x-oauth-basic@github.com/Acme/Web.git`,
    'https://user:p%40ss@github.com:8443/Acme/Web.git',
    'git@github.com:Acme/Web.git',
    'git@GITHUB.com:Acme/Web',
    'github.com:Acme/Web.git',
    `deploy:${SECRET}@github.com:Acme/Web.git`,
    'ssh://git@github.com/Acme/Web.git',
    'ssh://git@github.com:2222/Acme/Web.git',
    'git://github.com/Acme/Web.git',
    'git+ssh://git@github.com/Acme/Web.git',
    '  https://github.com/Acme/Web.git  ',
  ]) {
    assert.equal(normalizeRemote(url), same, url);
  }
  assert.equal(normalizeRemote('git@gitlab.example.com:group/sub/proj.git'), 'gitlab.example.com/group/sub/proj');
  assert.equal(normalizeRemote('https://gitlab.example.com/group/sub/proj.GIT'), 'gitlab.example.com/group/sub/proj');
});

test('normalizeRemote: local paths, file://, garbage and empty values → null; credentials never survive', () => {
  for (const url of [
    '',
    '   ',
    null,
    undefined,
    42,
    '/srv/git/repo.git',
    '../repo',
    './repo.git',
    'C:\\repos\\web',
    'C:/repos/web',
    'file:///srv/git/repo.git',
    'ftp://host/o/n',
    'https://github.com',
    'https://github.com/',
    'not a url',
    'a@b@github.com:o/n.git',
    `https://${'a'.repeat(3000)}.com/o/n`,
  ]) {
    assert.equal(normalizeRemote(url), null, String(url).slice(0, 40));
  }
  for (const url of [`https://u:${SECRET}@h.example/o/n.git`, `u:${SECRET}@h.example:o/n.git`]) {
    assert.ok(!normalizeRemote(url).includes(SECRET));
  }
});

// ---------- git config ----------

test('parseRemoteUrls: only url of [remote "x"], comments/quotes/CRLF, other sections ignored', () => {
  const text = [
    '[core]',
    '\trepositoryformatversion = 0',
    '\turl = https://not-a-remote.example/x/y',
    '[remote "origin"]',
    '\turl = git@github.com:Acme/Web.git ; trailing comment',
    '\tfetch = +refs/heads/*:refs/remotes/origin/*',
    '\tpushurl = https://push.example/a/b',
    '[REMOTE "up stream"]',
    '\tURL = "https://example.com/a/b#c.git"',
    '# [remote "commented"]',
    '[remote "dup"]',
    '\turl = https://github.com/Acme/Web.git',
    '\turl = https://mirror.example/o/n.git',
    '[remote]',
    '\turl = https://nameless.example/o/n',
    '[branch "main"]',
    '\tremote = origin',
    '',
  ].join('\r\n');
  assert.deepEqual(parseRemoteUrls(text), [
    'git@github.com:Acme/Web.git',
    'https://example.com/a/b#c.git',
    'https://github.com/Acme/Web.git',
    'https://mirror.example/o/n.git',
  ]);
  assert.deepEqual(parseRemoteUrls(''), []);
  assert.deepEqual(parseRemoteUrls(null), []);
});

/** A git-like directory: has `HEAD` (the reader does not trust a directory without it). */
async function gitDirAt(dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'HEAD'), 'ref: refs/heads/main\n');
}

test('readRemoteKeys: .git directory, deduplicated, local-path remotes skipped', async (t) => {
  const root = await tempDir(t);
  await gitDirAt(path.join(root, '.git'));
  await writeFile(
    path.join(root, '.git', 'config'),
    [
      '[remote "origin"]',
      `\turl = https://${SECRET}@github.com/Acme/Web.git`,
      '[remote "ssh"]',
      '\turl = git@github.com:Acme/Web.git',
      '[remote "local"]',
      '\turl = /srv/git/web.git',
      '',
    ].join('\n'),
  );
  const keys = await readRemoteKeys(root);
  assert.deepEqual(keys, ['github.com/Acme/Web']);
  assert.ok(!JSON.stringify(keys).includes(SECRET));
});

test('readRemoteKey: only the named remote — a fork with an upstream is identified by origin', async (t) => {
  const root = await tempDir(t);
  await gitDirAt(path.join(root, '.git'));
  await writeFile(
    path.join(root, '.git', 'config'),
    [
      '[remote "upstream"]',
      '\turl = git@github.com:acme/web.git',
      '[remote "origin"]',
      `\turl = https://${SECRET}@github.com/me/web-fork.git`,
      '[remote "local"]',
      '\turl = /srv/git/web.git',
      '',
    ].join('\n'),
  );
  assert.equal(await readRemoteKey(root, 'origin'), 'github.com/me/web-fork');
  assert.equal(await readRemoteKey(root, 'upstream'), 'github.com/acme/web');
  assert.equal(await readRemoteKey(root, 'local'), null, 'a local path is no identity');
  assert.equal(await readRemoteKey(root, 'nope'), null);
  assert.equal(await readRemoteKey(path.join(root, 'missing'), 'origin'), null);
  assert.deepEqual(parseRemotes('[remote "a"]\n\turl = x\n[remote "b"]\n\turl = y\n[branch "a"]\n\turl = z\n'), [
    { name: 'a', url: 'x' },
    { name: 'b', url: 'y' },
  ]);
});

test('readRemoteKeys: linked worktree — .git file → gitdir → commondir → main repository config', async (t) => {
  const base = await tempDir(t);
  const common = path.join(base, 'main', '.git');
  const gitDir = path.join(common, 'worktrees', 'orc-47');
  const root = path.join(base, 'orc-47');
  await gitDirAt(common);
  await gitDirAt(gitDir);
  await mkdir(root);
  await writeFile(path.join(common, 'config'), '[remote "origin"]\n\turl = git@github.com:acme/web.git\n');
  await writeFile(path.join(gitDir, 'commondir'), '../..\n');
  await writeFile(path.join(root, '.git'), `gitdir: ${gitDir}\n`);
  assert.equal(await gitConfigPath(root), path.join(common, 'config'));
  assert.deepEqual(await readRemoteKeys(root), ['github.com/acme/web']);

  // A relative gitdir (as `git worktree add --relative-paths` and submodules write it) resolves against the root.
  await writeFile(path.join(root, '.git'), `gitdir: ${path.relative(root, gitDir)}\n`);
  assert.deepEqual(await readRemoteKeys(root), ['github.com/acme/web']);

  // A submodule-like gitdir without commondir keeps its own config.
  const sub = path.join(base, 'sub');
  const subGit = path.join(base, 'main', '.git', 'modules', 'sub');
  await mkdir(sub);
  await gitDirAt(subGit);
  await writeFile(path.join(subGit, 'config'), '[remote "origin"]\n\turl = https://github.com/acme/sub.git\n');
  await writeFile(path.join(sub, '.git'), `gitdir: ${subGit}\n`);
  assert.deepEqual(await readRemoteKeys(sub), ['github.com/acme/sub']);

  // Not git-like: a gitdir without HEAD, a commondir pointing at a directory without HEAD, an oversized `.git` file.
  const bare = path.join(base, 'bare');
  await mkdir(path.join(base, 'plain'), { recursive: true });
  await writeFile(path.join(base, 'plain', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/plain.git\n');
  await mkdir(bare);
  await writeFile(path.join(bare, '.git'), `gitdir: ${path.join(base, 'plain')}\n`);
  assert.equal(await gitConfigPath(bare), null);
  await writeFile(path.join(gitDir, 'commondir'), '../../../plain\n');
  await writeFile(path.join(root, '.git'), `gitdir: ${gitDir}\n`);
  assert.equal(await gitConfigPath(root), null);
  await writeFile(path.join(sub, '.git'), `gitdir: ${subGit}\n${'#'.repeat(5000)}`);
  assert.deepEqual(await readRemoteKeys(sub), []);
});

test('readRemoteKeys: no .git, a broken .git file, a missing config → [] without errors', async (t) => {
  const root = await tempDir(t);
  assert.deepEqual(await readRemoteKeys(root), []);
  await writeFile(path.join(root, '.git'), 'garbage\n');
  assert.deepEqual(await readRemoteKeys(root), []);
  await writeFile(path.join(root, '.git'), `gitdir: ${path.join(root, 'nowhere')}\n`);
  assert.deepEqual(await readRemoteKeys(root), []);
});

test('readRemoteKeys: the file system is injected, a huge config is not read', async () => {
  const files = new Map([
    ['/w/.git/config', '[remote "o"]\n\turl = https://github.com/a/b.git\n'],
    ['/big/.git/config', `[remote "o"]\n\turl = https://github.com/a/b.git\n${'#'.repeat(2 * 1024 * 1024)}`],
  ]);
  const fs = {
    stat: async (p) => {
      if (files.has(p)) {
        return { isFile: () => true, isDirectory: () => false, size: files.get(p).length };
      }
      if (['/w/.git', '/big/.git'].includes(p)) {
        return { isFile: () => false, isDirectory: () => true, size: 0 };
      }
      if (['/w/.git/HEAD', '/big/.git/HEAD'].includes(p)) {
        return { isFile: () => true, isDirectory: () => false, size: 20 };
      }
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    readFile: async (p) => files.get(p),
  };
  assert.deepEqual(await readRemoteKeys('/w', fs), ['github.com/a/b']);
  assert.deepEqual(await readRemoteKeys('/big', fs), []);
});

// ---------- matcher ----------

const repo = (id, name, key = `github.com/${name}`) => ({ id, name, key: key.toLowerCase() });
const data = (over = {}) => ({ repos: [], mappings: [], projects: [], warnings: [], ...over });
const src = (connectionId, over = {}, org = connectionId) => ({
  connectionId,
  name: connectionId,
  url: 'https://sentry.example',
  org,
  data: data(over),
});

test('matchWorkspace: mapped — a code mapping gives the project; several mappings of one project are one candidate', () => {
  const out = matchWorkspace(
    ['github.com/Acme/Web'],
    [
      src('c1', {
        repos: [repo('1', 'Acme/Web'), repo('2', 'acme/api')],
        mappings: [
          { repoId: '1', slug: 'web' },
          { repoId: '1', slug: 'web' },
          { repoId: '2', slug: 'api' },
        ],
      }),
    ],
  );
  assert.equal(out.state, 'mapped');
  assert.deepEqual(out.match, {
    connectionId: 'c1',
    org: 'c1',
    projectSlug: 'web',
    repo: 'Acme/Web',
    source: 'code-mapping',
  });
  assert.equal(out.candidates.length, 1);
  assert.deepEqual(out.errors, []);
});

test('matchWorkspace: suggested — a repo without a mapping, one project named like it', () => {
  const out = matchWorkspace(
    ['github.com/acme/web'],
    [src('c1', { repos: [repo('1', 'acme/web')], projects: [{ slug: 'api' }, { slug: 'Web' }] })],
  );
  assert.equal(out.state, 'suggested');
  assert.equal(out.match.projectSlug, 'Web');
  assert.equal(out.match.source, 'slug');
});

test('matchWorkspace: ambiguous — several mapped projects, or the same repo in two organizations', () => {
  const two = matchWorkspace(
    ['github.com/acme/web'],
    [
      src('c1', {
        repos: [repo('1', 'acme/web')],
        mappings: [
          { repoId: '1', slug: 'web' },
          { repoId: '1', slug: 'web-worker' },
        ],
      }),
    ],
  );
  assert.equal(two.state, 'ambiguous');
  assert.equal(two.match, null);
  assert.deepEqual(two.candidates.map((c) => c.projectSlug).sort(), ['web', 'web-worker']);

  const orgs = matchWorkspace(
    ['github.com/acme/web'],
    ['c1', 'c2'].map((id) =>
      src(id, { repos: [repo('1', 'acme/web')], mappings: [{ repoId: '1', slug: 'web' }] }, `org-${id}`),
    ),
  );
  assert.equal(orgs.state, 'ambiguous');
  assert.deepEqual(orgs.candidates.map((c) => c.connectionId).sort(), ['c1', 'c2']);

  // Two suggestions are ambiguous too; a mapping beats a suggestion elsewhere.
  const guesses = matchWorkspace(
    ['github.com/acme/web'],
    ['c1', 'c2'].map((id) => src(id, { repos: [repo('1', 'acme/web')], projects: [{ slug: 'web' }] }, `org-${id}`)),
  );
  assert.equal(guesses.state, 'ambiguous');
  const mixed = matchWorkspace(
    ['github.com/acme/web'],
    [
      src('c1', { repos: [repo('1', 'acme/web')], mappings: [{ repoId: '1', slug: 'real' }] }, 'o1'),
      src('c2', { repos: [repo('1', 'acme/web')], projects: [{ slug: 'web' }] }, 'o2'),
    ],
  );
  assert.equal(mixed.state, 'mapped');
  assert.equal(mixed.match.projectSlug, 'real');
});

test('matchWorkspace: two connections to the same host and org are not an ambiguity', () => {
  const one = (id) => src(id, { repos: [repo('1', 'acme/web')], mappings: [{ repoId: '1', slug: 'web' }] }, 'acme');
  const out = matchWorkspace(['github.com/acme/web'], [one('c1'), one('c2')]);
  assert.equal(out.state, 'mapped');
  assert.equal(out.match.connectionId, 'c1');
});

test('matchWorkspace: unmapped — no repo matches, or a repo without a mapping and a same-named project', () => {
  const none = matchWorkspace(
    ['github.com/acme/web'],
    [
      src('c1', {
        repos: [repo('2', 'acme/api')],
        mappings: [{ repoId: '2', slug: 'api' }],
        projects: [{ slug: 'web' }],
      }),
    ],
  );
  assert.equal(none.state, 'unmapped');
  assert.deepEqual(none.candidates, []);
  const bare = matchWorkspace(
    ['github.com/acme/web'],
    [src('c1', { repos: [repo('1', 'acme/web')], projects: [{ slug: 'frontend' }] })],
  );
  assert.equal(bare.state, 'unmapped');
  assert.equal(matchWorkspace(['github.com/acme/web'], []).state, 'unmapped');
});

test('matchWorkspace: unknown — nothing found while a connection failed; a found match survives a failed neighbour', () => {
  const failed = {
    connectionId: 'bad',
    name: 'bad',
    url: 'https://x',
    org: 'bad',
    error: { code: 'sentry_forbidden', message: 'Access denied (403)' },
  };
  const out = matchWorkspace(['github.com/acme/web'], [failed, src('c1', { repos: [repo('2', 'acme/api')] })]);
  assert.equal(out.state, 'unknown');
  assert.deepEqual(out.errors, [
    { connectionId: 'bad', scope: 'connection', code: 'sentry_forbidden', message: 'Access denied (403)' },
  ]);

  const found = matchWorkspace(
    ['github.com/acme/web'],
    [failed, src('c1', { repos: [repo('1', 'acme/web')], mappings: [{ repoId: '1', slug: 'web' }] })],
  );
  // The failed connection could hold a second target: a single mapping is only suggested, not certain.
  assert.equal(found.state, 'suggested');
  assert.equal(found.match.projectSlug, 'web');
  assert.equal(found.match.source, 'code-mapping');
  assert.equal(found.errors.length, 1);

  // A warning of the matched connection's own `projects/` does not shake a mapping.
  const projectsWarn = { scope: 'projects', code: 'sentry_forbidden', message: 'Access denied (403)' };
  const own = matchWorkspace(
    ['github.com/acme/web'],
    [src('c1', { repos: [repo('1', 'acme/web')], mappings: [{ repoId: '1', slug: 'web' }], warnings: [projectsWarn] })],
  );
  assert.equal(own.state, 'mapped');
  assert.equal(own.errors[0].scope, 'projects');

  // code-mappings unavailable: it matters only if a repo matched (the mapping could be there).
  const warn = { scope: 'code-mappings', code: 'sentry_forbidden', message: 'Access denied (403)' };
  assert.equal(
    matchWorkspace(['github.com/acme/web'], [src('c1', { repos: [repo('1', 'acme/web')], warnings: [warn] })]).state,
    'unknown',
  );
  assert.equal(
    matchWorkspace(['github.com/acme/web'], [src('c1', { repos: [repo('2', 'acme/api')], warnings: [warn] })]).state,
    'unmapped',
  );
  const guess = matchWorkspace(
    ['github.com/acme/web'],
    [src('c1', { repos: [repo('1', 'acme/web')], projects: [{ slug: 'web' }], warnings: [warn] })],
  );
  assert.equal(guess.state, 'suggested');
  assert.equal(guess.errors[0].scope, 'code-mappings');
});

test('matchWorkspace: a cut list (truncated) never gives a false unmapped or a certain mapped', () => {
  const cut = (scope) => ({
    scope,
    code: 'truncated',
    message: 'Stopped after 10 pages of 100; the list is incomplete',
  });
  const web = ['github.com/acme/web'];
  // repos/ cut: the repo may be on a page we did not read → unknown, even though nothing matched.
  assert.equal(
    matchWorkspace(web, [src('c1', { repos: [repo('2', 'acme/api')], warnings: [cut('repos')] })]).state,
    'unknown',
  );
  // code-mappings/ cut, the repo matched, no mapping read: unknown; with a suggestion by name: suggested.
  assert.equal(
    matchWorkspace(web, [src('c1', { repos: [repo('1', 'acme/web')], warnings: [cut('code-mappings')] })]).state,
    'unknown',
  );
  assert.equal(
    matchWorkspace(web, [
      src('c1', { repos: [repo('1', 'acme/web')], projects: [{ slug: 'web' }], warnings: [cut('code-mappings')] }),
    ]).state,
    'suggested',
  );
  // A mapping found in a cut list may be one of several: suggested, not mapped.
  for (const scope of ['repos', 'code-mappings']) {
    const out = matchWorkspace(web, [
      src('c1', { repos: [repo('1', 'acme/web')], mappings: [{ repoId: '1', slug: 'web' }], warnings: [cut(scope)] }),
    ]);
    assert.equal(out.state, 'suggested', scope);
    assert.equal(out.match.source, 'code-mapping');
  }
  // projects/ cut only loses suggestions: a mapping stays certain.
  const projects = matchWorkspace(web, [
    src('c1', {
      repos: [repo('1', 'acme/web')],
      mappings: [{ repoId: '1', slug: 'web' }],
      warnings: [cut('projects')],
    }),
  ]);
  assert.equal(projects.state, 'mapped');
});

// ---------- the handler ----------

/** An orca whose only (focused) workspace is at `root`; an in-memory file system with one repository config at `/w`. */
const fakeOrcaFor = (root) => ({
  host: {
    has: () => true,
    call: async (m) =>
      m === 'workspace.readContext'
        ? { workspaceId: 'w' }
        : { workspaces: [{ id: 'w', name: 'w', path: root, hostId: 'local' }] },
  },
});
const gitFs = (url) => ({
  stat: async (p) => {
    if (p === '/w/.git') {
      return { isFile: () => false, isDirectory: () => true, size: 0 };
    }
    if (p === '/w/.git/config' || p === '/w/.git/HEAD') {
      return { isFile: () => true, isDirectory: () => false, size: 10 };
    }
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  },
  readFile: async () => `[remote "o"]\nurl = ${url}\n`,
});
const tokenless = {
  list: async () => ({ connections: [{ id: 'a', name: 'a', url: 'https://sentry.example', org: 'acme' }] }),
  resolveConnection: async () => {
    throw new SentryError('Connection "a" has no token — edit the connection', { errorCode: 'invalid_token' });
  },
};

let sentry;
const calls = () => sentry.requests.map((r) => `${r.method} ${r.path}`);
const count = (route) => calls().filter((c) => c === route).length;

before(async () => {
  sentry = await startFakeSentry();
  const mappingsOf = (items) => (r) => {
    // As Sentry does: without project=-1 only the projects the user is a member of would come back.
    assert.equal(r.query.get('project'), '-1');
    return { body: items };
  };
  sentry.route('GET /api/0/organizations/acme/repos/', () => ({
    body: [
      {
        id: '1',
        name: 'Acme/Web',
        url: 'https://github.com/Acme/Web',
        provider: { id: 'integrations:github', name: 'GitHub' },
      },
      { id: '2', name: 'acme/api', url: 'https://github.com/acme/api', provider: { id: 'integrations:github' } },
      // No url: the provider's SaaS host + name still match.
      { id: '3', name: 'acme/docs', url: null, provider: { id: 'integrations:github' } },
      { id: '4', name: 'acme/lonely', url: 'https://github.com/acme/lonely', provider: { id: 'integrations:github' } },
    ],
  }));
  sentry.route(
    'GET /api/0/organizations/acme/code-mappings/',
    mappingsOf([
      {
        id: '10',
        repoId: '1',
        repoName: 'Acme/Web',
        projectId: '7',
        projectSlug: 'web',
        stackRoot: '',
        sourceRoot: '',
      },
      {
        id: '11',
        repoId: '1',
        repoName: 'Acme/Web',
        projectId: '7',
        projectSlug: 'web',
        stackRoot: 'a/',
        sourceRoot: 'b/',
      },
      {
        id: '12',
        repoId: '2',
        repoName: 'acme/api',
        projectId: '8',
        projectSlug: 'api-backend',
        stackRoot: '',
        sourceRoot: '',
      },
      {
        id: '13',
        repoId: '2',
        repoName: 'acme/api',
        projectId: '9',
        projectSlug: 'api-worker',
        stackRoot: '',
        sourceRoot: '',
      },
    ]),
  );
  sentry.route('GET /api/0/organizations/acme/projects/', () => ({
    body: [
      { id: '7', slug: 'web', name: 'Web' },
      { id: '8', slug: 'api-backend', name: 'API' },
      { id: '9', slug: 'api-worker', name: 'API worker' },
      { id: '11', slug: 'docs', name: 'Docs' },
    ],
  }));
  // The second organization: only a repo + the suggestion by name; code-mappings are forbidden there.
  sentry.route('GET /api/0/organizations/beta/repos/', () => ({
    body: [
      {
        id: '1',
        name: 'beta/service',
        url: 'https://gitlab.example.com/beta/service',
        provider: { id: 'integrations:gitlab' },
      },
      // A self-hosted GitLab with a web port; the remote below uses ssh on another port.
      {
        id: '2',
        name: 'beta/ported',
        url: 'https://gitlab.example.com:8443/beta/ported',
        provider: { id: 'integrations:gitlab' },
      },
      // No url: gitlab.com must not be assumed for a GitLab repo (it is mostly self-hosted).
      { id: '3', name: 'beta/nourl', url: null, provider: { id: 'integrations:gitlab' } },
    ],
  }));
  sentry.route('GET /api/0/organizations/beta/code-mappings/', () => ({ status: 403, body: { detail: 'forbidden' } }));
  sentry.route('GET /api/0/organizations/beta/projects/', () => ({
    body: [
      { id: '1', slug: 'service', name: 'Service' },
      { id: '2', slug: 'ported', name: 'Ported' },
      { id: '3', slug: 'nourl', name: 'No url' },
    ],
  }));
  // projects/ down, the rest fine.
  sentry.route('GET /api/0/organizations/noprojects/repos/', () => ({
    body: [{ id: '1', name: 'Acme/Web', url: 'https://github.com/Acme/Web', provider: { id: 'integrations:github' } }],
  }));
  sentry.route('GET /api/0/organizations/noprojects/code-mappings/', () => ({
    body: [{ id: '1', repoId: '1', projectSlug: 'web' }],
  }));
  sentry.route('GET /api/0/organizations/noprojects/projects/', () => ({ status: 500, body: { detail: 'boom' } }));
  // Two pages by the Link cursor: the repo and its mapping are on the second page.
  const paged = (first, second) => (r) => {
    assert.equal(r.query.get('per_page'), '100');
    const last = r.query.get('cursor') === 'c2';
    return {
      body: last ? second : first,
      headers: {
        Link: `<${sentry.url}/x>; rel="next"; results="${last ? 'false' : 'true'}"; cursor="${last ? 'c3' : 'c2'}"`,
      },
    };
  };
  const web = {
    id: '1',
    name: 'Acme/Web',
    url: 'https://github.com/Acme/Web',
    provider: { id: 'integrations:github' },
  };
  const other = {
    id: '9',
    name: 'acme/other',
    url: 'https://github.com/acme/other',
    provider: { id: 'integrations:github' },
  };
  sentry.route('GET /api/0/organizations/paged/repos/', paged([other], [web]));
  sentry.route(
    'GET /api/0/organizations/paged/code-mappings/',
    paged([{ repoId: '9', projectSlug: 'x' }], [{ repoId: '1', projectSlug: 'web' }]),
  );
  sentry.route('GET /api/0/organizations/paged/projects/', () => ({ body: [] }));
  // A list that never ends: the reader stops at MAX_PAGES and says so. The repo is on every page.
  sentry.route('GET /api/0/organizations/endless/repos/', () => ({
    body: [web],
    headers: { Link: `<${sentry.url}/x>; rel="next"; results="true"; cursor="more"` },
  }));
  sentry.route('GET /api/0/organizations/endless/code-mappings/', () => ({
    body: [{ repoId: '1', projectSlug: 'web' }],
  }));
  sentry.route('GET /api/0/organizations/endless/projects/', () => ({ body: [] }));
  sentry.route('GET /api/0/organizations/broken/repos/', () => ({ status: 500, body: { detail: 'boom' } }));
  sentry.route('GET /api/0/organizations/denied/repos/', () => ({
    status: 403,
    body: { detail: 'You do not have permission' },
  }));
});
after(() => sentry.close());
afterEach(() => deactivate());

/** A fake orca with an in-memory storage/secrets and a focused workspace `root` (the registered workspaces are `extra`). */
async function setup(t, orgs, { remotes, extra = [], dotGit = true } = {}) {
  const root = await tempDir(t);
  if (dotGit) {
    await gitDirAt(path.join(root, '.git'));
    await writeFile(
      path.join(root, '.git', 'config'),
      (remotes ?? [`https://${SECRET}:x-oauth-basic@github.com/Acme/Web.git`])
        .map((url, i) => `[remote "r${i}"]\n\turl = ${url}\n`)
        .join(''),
    );
  }
  const handlers = {};
  const store = new Map();
  const secrets = new Map();
  const logs = [];
  const workspaces = [{ id: 'ws-1', name: 'orc-47', path: root, branch: 'orc-47', hostId: 'local' }, ...extra];
  activate({
    panels: { handle: (name, fn) => (handlers[name] = fn), post() {} },
    commands: { register() {} },
    events: { on() {} },
    host: {
      has: () => true,
      call: async (m) => {
        if (m === 'secrets.protection') {
          return { status: 'os-keyring' };
        }
        if (m === 'workspace.readContext') {
          return { workspaceId: 'ws-1', displayName: 'orc-47', branch: 'orc-47' };
        }
        if (m === 'workspace.list') {
          return { workspaces };
        }
        return {};
      },
    },
    storage: {
      get: async (k) => (store.has(k) ? structuredClone(store.get(k)) : null),
      set: async (k, v) => store.set(k, structuredClone(v)),
      delete: async (k) => store.delete(k),
    },
    secrets: {
      get: async (k) => secrets.get(k) ?? null,
      set: async (k, v) => secrets.set(k, v),
      delete: async (k) => secrets.delete(k),
    },
    log: (m) => logs.push(m),
  });
  const call = async (name, input) => {
    const out = await handlers[name](input, {});
    const text = JSON.stringify(out);
    assert.deepEqual(JSON.parse(text), out, `${name}: response is plain JSON`);
    for (const secret of [TOKEN, SECRET, 'x-oauth-basic']) {
      assert.ok(!text.includes(secret), `${name}: no secrets in the response`);
    }
    return out;
  };
  const ids = {};
  for (const org of orgs) {
    ids[org] = (await call(REQUESTS.connectionsSave, { name: org, url: sentry.url, org, token: TOKEN })).id;
  }
  return { call, ids, logs, root, resolve: (input) => call(REQUESTS.reposResolve, input) };
}

const GET_ONLY = (r) => r.method === 'GET';
const LEGACY = /\/api\/0\/projects\/[^/]+\/[^/]+\/repo\//;

test('repos.resolve: mapped — repo found by the remote with credentials, project from the code mapping', async (t) => {
  const f = await setup(t, ['acme']);
  sentry.requests.length = 0;
  const out = await f.resolve({});
  assert.equal(out.state, 'mapped');
  assert.deepEqual(out.match, {
    connectionId: f.ids.acme,
    org: 'acme',
    projectSlug: 'web',
    repo: 'Acme/Web',
    source: 'code-mapping',
  });
  assert.deepEqual(out.errors, []);
  assert.equal(out.remotes, 1);
  assert.equal(out.connections, 1);

  // Org-scoped, read-only, never the old per-project repo path; the token is sent but never returned.
  assert.ok(sentry.requests.every(GET_ONLY), 'GET only');
  assert.ok(
    sentry.requests.every((r) => !LEGACY.test(r.path)),
    'no legacy /projects/{org}/{slug}/repo/',
  );
  assert.deepEqual(calls().sort(), [
    'GET /api/0/organizations/acme/code-mappings/',
    'GET /api/0/organizations/acme/projects/',
    'GET /api/0/organizations/acme/repos/',
  ]);
  assert.ok(sentry.requests.every((r) => r.headers.authorization === `Bearer ${TOKEN}`));
  assert.deepEqual(f.logs, [], 'nothing is logged');
});

test('repos.resolve: the repo without a url matches by provider host + name, then suggested by the project slug', async (t) => {
  const f = await setup(t, ['acme'], { remotes: ['git@github.com:acme/docs.git'] });
  const out = await f.resolve();
  assert.equal(out.state, 'suggested');
  assert.equal(out.match.projectSlug, 'docs');
  assert.equal(out.match.source, 'slug');
});

test('repos.resolve: ambiguous (two projects mapped), unmapped (repo without a project, foreign repo, no remotes)', async (t) => {
  const f = await setup(t, ['acme'], { remotes: ['https://github.com/acme/api.git'] });
  const amb = await f.resolve({});
  assert.equal(amb.state, 'ambiguous');
  assert.deepEqual(amb.candidates.map((c) => c.projectSlug).sort(), ['api-backend', 'api-worker']);

  const lonely = await setup(t, ['acme'], { remotes: ['https://github.com/acme/lonely.git'] });
  assert.equal((await lonely.resolve({})).state, 'unmapped');

  const foreign = await setup(t, ['acme'], { remotes: ['https://github.com/someone/else.git'] });
  assert.equal((await foreign.resolve({})).state, 'unmapped');

  sentry.requests.length = 0;
  const bare = await setup(t, ['acme'], { dotGit: false });
  sentry.requests.length = 0;
  const none = await bare.resolve({});
  assert.equal(none.state, 'unmapped');
  assert.equal(none.remotes, 0);
  assert.equal(sentry.requests.length, 0, 'no remotes — Sentry is not asked');
});

test('repos.resolve: an API error on one connection does not break the others', async (t) => {
  const f = await setup(t, ['broken', 'acme', 'denied']);
  const out = await f.resolve({});
  // The mapping is found, but the failed connections might have held a second target: suggested, not mapped.
  assert.equal(out.state, 'suggested');
  assert.equal(out.match.source, 'code-mapping');
  assert.equal(out.match.connectionId, f.ids.acme);
  // In the order of the connections list.
  assert.deepEqual(
    out.errors.map((e) => [e.connectionId, e.scope, e.code]),
    [
      [f.ids.broken, 'connection', 'sentry_unavailable'],
      [f.ids.denied, 'connection', 'sentry_forbidden'],
    ],
  );
  for (const e of out.errors) {
    assert.match(e.message, /\(\d{3}\)/);
    assert.ok(!e.message.startsWith('['), 'the [code] prefix is not duplicated in the text');
  }
});

test('repos.resolve: unknown when nothing matched and a connection is unavailable; a connection without a token is an error', async (t) => {
  const f = await setup(t, ['acme', 'broken'], { remotes: ['https://github.com/someone/else.git'] });
  const out = await f.resolve({});
  assert.equal(out.state, 'unknown');
  assert.equal(out.match, null);
  assert.deepEqual(
    out.errors.map((e) => e.code),
    ['sentry_unavailable'],
  );

  // A connection whose token is gone from the keyring: reported as an error, the rest still work.
  const map = createRepoMap(fakeOrcaFor('/w'), tokenless, { fs: gitFs('https://github.com/Acme/Web.git') });
  const res = await map.resolve();
  assert.equal(res.state, 'unknown');
  assert.deepEqual(res.errors, [
    {
      connectionId: 'a',
      scope: 'connection',
      code: 'invalid_token',
      message: 'Connection "a" has no token — edit the connection',
    },
  ]);
});

test('repos.resolve: code-mappings forbidden degrades — the suggestion by name stays, the error is reported', async (t) => {
  const f = await setup(t, ['beta'], { remotes: ['git@gitlab.example.com:beta/service.git'] });
  const out = await f.resolve({});
  assert.equal(out.state, 'suggested');
  assert.equal(out.match.projectSlug, 'service');
  assert.deepEqual(
    out.errors.map((e) => [e.scope, e.code]),
    [['code-mappings', 'sentry_forbidden']],
  );
});

test('repos.resolve: Sentry data is cached for a few minutes, a failed connection for a shorter time', async () => {
  let t = 1_000_000;
  const conns = {
    list: async () => ({
      connections: [
        { id: 'a', name: 'a', url: sentry.url, org: 'acme' },
        { id: 'b', name: 'b', url: sentry.url, org: 'broken' },
      ],
    }),
    resolveConnection: async ({ connectionId }) => ({
      id: connectionId,
      url: sentry.url,
      org: connectionId === 'a' ? 'acme' : 'broken',
      token: TOKEN,
    }),
  };
  const map = createRepoMap(fakeOrcaFor('/w'), conns, { fs: gitFs('https://github.com/Acme/Web.git'), now: () => t });
  sentry.requests.length = 0;
  await map.resolve();
  await map.resolve();
  assert.equal(count('GET /api/0/organizations/acme/repos/'), 1);
  assert.equal(count('GET /api/0/organizations/broken/repos/'), 1);
  t += ERROR_TTL_MS + 1;
  await map.resolve();
  assert.equal(count('GET /api/0/organizations/acme/repos/'), 1, 'good data lives longer than an error');
  assert.equal(count('GET /api/0/organizations/broken/repos/'), 2);
  t += CACHE_TTL_MS;
  await map.resolve();
  assert.equal(count('GET /api/0/organizations/acme/repos/'), 2);
});

/** A repo map over fake connections `list` (the array is edited by the test) with a clock the test moves. */
function mapOver(list, clock) {
  const conns = {
    list: async () => ({ connections: list }),
    resolveConnection: async ({ connectionId }) => ({ ...list.find((c) => c.id === connectionId), token: TOKEN }),
  };
  return createRepoMap(fakeOrcaFor('/w'), conns, { fs: gitFs('https://github.com/Acme/Web.git'), now: () => clock.t });
}

test('repos.resolve: the cache drops entries of deleted and edited connections and re-reads after an edit', async () => {
  const clock = { t: 1_000_000 };
  const list = [
    { id: 'a', name: 'a', url: sentry.url, org: 'acme' },
    { id: 'b', name: 'b', url: sentry.url, org: 'noprojects' },
  ];
  const map = mapOver(list, clock);
  sentry.requests.length = 0;
  await map.resolve();
  assert.equal(map.cacheSize(), 2);

  // Edit of the org: the old entry goes, the new key is fetched; the other connection is served from the cache.
  list[0] = { ...list[0], org: 'beta' };
  await map.resolve();
  assert.equal(map.cacheSize(), 2, 'the entry of the old org is gone');
  assert.equal(count('GET /api/0/organizations/beta/repos/'), 1);
  assert.equal(count('GET /api/0/organizations/noprojects/repos/'), 1);

  // Deletion.
  list.splice(0, 1);
  await map.resolve();
  assert.equal(map.cacheSize(), 1);

  // Expired entries are removed even when nothing asks for them again.
  clock.t += CACHE_TTL_MS + 1;
  list.length = 0;
  await map.resolve();
  assert.equal(map.cacheSize(), 0);
});

test('repos.resolve: a slow failure is cached from its arrival, not from the start of the request', async () => {
  const clock = { t: 5_000_000 };
  sentry.route('GET /api/0/organizations/slowfail/repos/', () => {
    clock.t += 3 * ERROR_TTL_MS; // the request "took" longer than the error lives
    return { status: 500, body: { detail: 'boom' } };
  });
  const map = mapOver([{ id: 's', name: 's', url: sentry.url, org: 'slowfail' }], clock);
  sentry.requests.length = 0;
  assert.equal((await map.resolve()).state, 'unknown');
  await map.resolve();
  assert.equal(
    count('GET /api/0/organizations/slowfail/repos/'),
    1,
    'the second resolve is served from the error cache',
  );
  clock.t += ERROR_TTL_MS + 1;
  await map.resolve();
  assert.equal(count('GET /api/0/organizations/slowfail/repos/'), 2);
});

test('repos.resolve: pagination follows the Link cursor — the repo and its mapping on the second page', async (t) => {
  const f = await setup(t, ['paged']);
  sentry.requests.length = 0;
  const out = await f.resolve({});
  assert.equal(out.state, 'mapped');
  assert.equal(out.match.projectSlug, 'web');
  assert.deepEqual(
    sentry.requests.filter((r) => r.path.endsWith('/repos/')).map((r) => r.query.get('cursor')),
    [null, 'c2'],
  );
  assert.deepEqual(
    sentry.requests.filter((r) => r.path.endsWith('/code-mappings/')).map((r) => r.query.get('cursor')),
    [null, 'c2'],
  );
});

test('repos.resolve: an endless list stops at the page limit with a truncated warning, never a certain answer', async (t) => {
  const found = await setup(t, ['endless']);
  sentry.requests.length = 0;
  const out = await found.resolve({});
  assert.equal(count('GET /api/0/organizations/endless/repos/'), MAX_PAGES);
  assert.equal(out.state, 'suggested', 'the mapping is there, but the repos list is cut');
  assert.equal(out.match.source, 'code-mapping');
  assert.deepEqual(
    out.errors.map((e) => [e.connectionId, e.scope, e.code]),
    [[found.ids.endless, 'repos', 'truncated']],
  );

  // Nothing matched in the part we read: not "unmapped" — the tail may hold the repo.
  const foreign = await setup(t, ['endless'], { remotes: ['https://github.com/someone/else.git'] });
  assert.equal((await foreign.resolve({})).state, 'unknown');
});

test('repos.resolve: projects/ down — a mapping is still mapped, the warning is reported', async (t) => {
  const f = await setup(t, ['noprojects']);
  const out = await f.resolve({});
  assert.equal(out.state, 'mapped');
  assert.equal(out.match.projectSlug, 'web');
  assert.deepEqual(
    out.errors.map((e) => [e.scope, e.code]),
    [['projects', 'sentry_unavailable']],
  );
});

test('repos.resolve: a self-hosted repo url with a web port matches an ssh remote on another port', async (t) => {
  const f = await setup(t, ['beta'], { remotes: ['ssh://git@gitlab.example.com:2222/beta/ported.git'] });
  const out = await f.resolve({});
  assert.equal(out.state, 'suggested');
  assert.equal(out.match.repo, 'beta/ported');
  assert.equal(out.match.projectSlug, 'ported');
});

test('repos.resolve: a GitLab repo without a url is not assumed to live on gitlab.com', async (t) => {
  const f = await setup(t, ['beta'], { remotes: ['git@gitlab.com:beta/nourl.git'] });
  const out = await f.resolve({});
  assert.equal(out.state, 'unmapped');
  assert.equal(out.match, null);
});

test('repos.resolve: workspaceId picks a workspace from workspace.list; bad input → structured errors', async (t) => {
  const other = await tempDir(t);
  await gitDirAt(path.join(other, '.git'));
  await writeFile(path.join(other, '.git', 'config'), '[remote "o"]\n\turl = git@github.com:acme/api.git\n');
  const f = await setup(t, ['acme'], {
    extra: [
      { id: 'ws-2', name: 'other', path: other, hostId: 'local' },
      { id: 'ws-3', name: 'remote', path: '/srv/x', hostId: 'ssh:box' },
    ],
  });
  assert.equal((await f.resolve({ workspaceId: 'ws-2' })).state, 'ambiguous');
  assert.equal((await f.resolve({ workspaceId: 'ws-1' })).state, 'mapped');

  for (const [input, code] of [
    [{ workspaceId: 'nope' }, 'workspace_not_found'],
    [{ workspaceId: 'ws-3' }, 'workspace_remote'],
    [{ workspaceId: 7 }, 'invalid_params'],
    [{ workspaceId: '' }, 'invalid_params'],
  ]) {
    await assert.rejects(
      () => f.resolve(input),
      (e) => {
        assert.equal(e.errorCode, code);
        assert.match(e.message, new RegExp(`^\\[${code}\\] `));
        return true;
      },
      JSON.stringify(input),
    );
  }
  // The handler tolerates a missing input as well as null.
  assert.equal((await f.resolve(null)).state, 'mapped');
  assert.equal((await f.resolve(undefined)).state, 'mapped');
});
