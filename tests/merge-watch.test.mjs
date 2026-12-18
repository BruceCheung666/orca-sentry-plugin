import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { createActions } from '../worker/actions.mjs';
import { createConnections } from '../worker/connections.mjs';
import { createLinks } from '../worker/links.mjs';
import {
  checkMerged,
  createGit,
  createMergeWatch,
  fetchRemote,
  isSafeRef,
  MERGED_PREFIX,
  normalizeBranch,
  RETRY_DELAYS_MS,
  registerMergeWatch,
  resolveTargetRef,
  SETTINGS_KEY,
} from '../worker/merge-watch.mjs';
import { ERROR_CODES, EVENTS, REQUESTS } from '../worker/protocol.mjs';
import { issueFixture, startFakeSentry } from './helpers/fake-sentry.mjs';

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const REPO_KEY = 'github.com/acme/app';
const WS1 = 'identity:wt2:local:11111111-1111-4111-8111-111111111111';
const WS2 = 'identity:wt2:local:22222222-2222-4222-8222-222222222222';
const ISSUE = '1001';

mkdirSync('.tmp', { recursive: true });
const root = mkdtempSync(path.join(path.resolve('.tmp'), 'merge-'));
after(() => rmSync(root, { recursive: true, force: true }));

// ---------- real temporary git repositories ----------

const g = (cwd, ...args) =>
  execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (cwd, file, text) => writeFileSync(path.join(cwd, file), text);
const commitIn = (cwd, file, text, msg = `edit ${file}`) => {
  put(cwd, file, text);
  g(cwd, 'add', '.');
  g(cwd, 'commit', '-qm', msg);
  return g(cwd, 'rev-parse', 'HEAD');
};

let repoCount = 0;
/** origin (bare) + a clone on `main` with origin/HEAD set; `wt(branch)` adds a worktree of a new branch from origin/main. */
function makeRepo() {
  const name = `r${++repoCount}`;
  const origin = path.join(root, `${name}-origin.git`);
  const main = path.join(root, `${name}-main`);
  mkdirSync(origin);
  g(origin, 'init', '-q', '--bare', '-b', 'main');
  g(root, 'clone', '-q', origin, main);
  g(main, 'checkout', '-q', '-b', 'main');
  commitIn(main, 'a.txt', 'a\n', 'init');
  g(main, 'push', '-q', 'origin', 'main');
  g(main, 'remote', 'set-head', 'origin', 'main');
  return {
    origin,
    main,
    wt(branch) {
      const dir = path.join(root, `${name}-${branch.replaceAll('/', '-')}`);
      g(main, 'worktree', 'add', '-q', '-b', branch, dir, 'origin/main');
      return dir;
    },
    push: () => g(main, 'push', '-q', 'origin', 'main'),
  };
}

const realGit = () => createGit({ env: ENV });
async function detect(wt, branch) {
  const git = realGit();
  await fetchRemote(git, wt);
  return checkMerged(git, wt, branch, await resolveTargetRef(git, wt));
}

test('merge commit: not merged before, merged after, the merge commit is named', async () => {
  const r = makeRepo();
  const wt = r.wt('feat/merge');
  commitIn(wt, 'm.txt', 'm\n');
  assert.deepEqual(await detect(wt, 'feat/merge'), { merged: false, reason: 'not_merged' });
  g(r.main, 'merge', '--no-ff', '-q', 'feat/merge', '-m', 'Merge feat/merge');
  const merge = g(r.main, 'rev-parse', 'HEAD');
  commitIn(r.main, 'later.txt', 'later\n');
  r.push();
  assert.deepEqual(await detect(wt, 'feat/merge'), { merged: true, reason: 'ancestor', commit: merge });
});

test('fast-forward merge: merged, commit is the branch tip', async () => {
  const r = makeRepo();
  const wt = r.wt('feat/ff');
  const tip = commitIn(wt, 'f.txt', 'f\n');
  g(r.main, 'merge', '--ff-only', '-q', 'feat/ff');
  r.push();
  assert.deepEqual(await detect(wt, 'feat/ff'), { merged: true, reason: 'ancestor', commit: tip });
});

test('squash merge: merged by tree, also after the target moved on', async () => {
  const r = makeRepo();
  const wt = r.wt('feat/squash');
  commitIn(wt, 's1.txt', '1\n');
  commitIn(wt, 's2.txt', '2\n');
  assert.equal((await detect(wt, 'feat/squash')).merged, false);
  g(r.main, 'merge', '--squash', '-q', 'feat/squash');
  g(r.main, 'commit', '-qm', 'squash feat/squash');
  const squash = g(r.main, 'rev-parse', 'HEAD');
  r.push();
  assert.deepEqual(await detect(wt, 'feat/squash'), { merged: true, reason: 'tree', commit: squash });
  commitIn(r.main, 'other.txt', 'other\n');
  r.push();
  const after = await detect(wt, 'feat/squash');
  assert.equal(after.merged, true);
  assert.equal(after.reason, 'tree');
});

test('rebase merge (cherry-picked commits): merged by tree', async () => {
  const r = makeRepo();
  const wt = r.wt('feat/rebase');
  const own = commitIn(wt, 'r.txt', 'r\n');
  commitIn(r.main, 'other.txt', 'other\n');
  g(r.main, 'cherry-pick', own);
  r.push();
  const res = await detect(wt, 'feat/rebase');
  assert.equal(res.merged, true);
  assert.equal(res.reason, 'tree');
});

test('unmerged branch, a conflicting branch: not merged', async () => {
  const r = makeRepo();
  const wt = r.wt('feat/open');
  commitIn(wt, 'a.txt', 'branch change\n');
  commitIn(r.main, 'a.txt', 'main change\n');
  r.push();
  assert.deepEqual(await detect(wt, 'feat/open'), { merged: false, reason: 'not_merged' });
});

test('a branch with no commits of its own is never merged: untouched, target moved on, rebased onto the target', async () => {
  const r = makeRepo();
  const wt = r.wt('feat/empty');
  assert.deepEqual(await detect(wt, 'feat/empty'), { merged: false, reason: 'no_own_commits' });
  commitIn(r.main, 'x.txt', 'x\n');
  r.push();
  assert.deepEqual(await detect(wt, 'feat/empty'), { merged: false, reason: 'no_own_commits' });
  g(wt, 'rebase', '-q', 'origin/main');
  assert.deepEqual(await detect(wt, 'feat/empty'), { merged: false, reason: 'no_own_commits' });
});

test('a branch whose commits net to nothing has nothing to merge', async () => {
  const r = makeRepo();
  const wt = r.wt('feat/netzero');
  commitIn(wt, 'z.txt', 'z\n');
  g(wt, 'rm', '-q', 'z.txt');
  g(wt, 'commit', '-qm', 'revert z');
  commitIn(r.main, 'other.txt', 'other\n');
  r.push();
  assert.deepEqual(await detect(wt, 'feat/netzero'), { merged: false, reason: 'no_net_change' });
});

test('missing branch and the default branch itself: not merged', async () => {
  const r = makeRepo();
  const wt = r.wt('feat/any');
  assert.deepEqual(await detect(wt, 'ghost'), { merged: false, reason: 'missing_branch' });
  assert.deepEqual(await detect(wt, 'main'), { merged: false, reason: 'default_branch' });
  assert.deepEqual(await detect(wt, 'refs/heads/main'), { merged: false, reason: 'default_branch' });
});

test('origin/HEAD is read once as a name: the target follows a fetch, a missing origin/HEAD gives null', async () => {
  const r = makeRepo();
  const git = realGit();
  assert.deepEqual(await resolveTargetRef(git, r.main), {
    ref: 'refs/remotes/origin/main',
    short: 'origin/main',
    branch: 'main',
  });
  g(r.main, 'remote', 'set-head', 'origin', '-d');
  assert.equal(await resolveTargetRef(git, r.main), null);
});

test('an unsafe origin/HEAD is not followed', async () => {
  const answer = (stdout) => async () => ({ code: 0, stdout });
  for (const bad of [
    'refs/remotes/origin/--upload-pack=x\n',
    'refs/remotes/origin/a b\n',
    'refs/remotes/origin/a..b\n',
    'refs/remotes/origin/x.lock\n',
    'refs/remotes/other/main\n',
    'refs/heads/main\n',
    '',
  ]) {
    assert.equal(await resolveTargetRef(answer(bad), '/w'), null, JSON.stringify(bad));
  }
  assert.deepEqual(await resolveTargetRef(answer('refs/remotes/origin/release/1.x\n'), '/w'), {
    ref: 'refs/remotes/origin/release/1.x',
    short: 'origin/release/1.x',
    branch: 'release/1.x',
  });
  assert.equal(await resolveTargetRef(async () => ({ code: 1, stdout: '' }), '/w'), null);
});

test('a repository cannot run code through the check: fsmonitor and hooks stay silent', async (t) => {
  if (process.platform === 'win32') {
    t.skip('shell hooks');
    return;
  }
  const r = makeRepo();
  const wt = r.wt('feat/cfg');
  commitIn(wt, 'c.txt', 'c\n');
  let advanced = 0;
  // origin moves from a scratch clone, so the repository under test has no part in it (and runs none of its own hooks).
  const advance = () => {
    const clone = path.join(root, `adv-${repoCount}-${++advanced}`);
    g(root, 'clone', '-q', r.origin, clone);
    commitIn(clone, `adv${advanced}.txt`, 'x\n');
    g(clone, 'push', '-q', 'origin', 'HEAD:main');
  };
  const script = (file, mark) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
  };
  const mark = (name) => path.join(root, `mark-${repoCount}-${name}`);
  const ours = async () => {
    const git = realGit();
    assert.equal(await fetchRemote(git, wt), true);
    const res = await checkMerged(git, wt, 'feat/cfg', await resolveTargetRef(git, wt));
    assert.equal(res.reason, 'not_merged');
  };

  // The repository's own hooks directory and an fsmonitor command in its config.
  script(path.join(r.main, '.git', 'hooks', 'reference-transaction'), mark('hook'));
  script(path.join(root, `fsmonitor-${repoCount}`), mark('fsmonitor'));
  g(r.main, 'config', 'core.fsmonitor', path.join(root, `fsmonitor-${repoCount}`));
  advance();
  // Control: plain git does run both on this repository, so the silence below means something.
  g(wt, 'fetch', '-q', 'origin');
  g(wt, 'status', '-s');
  assert.ok(existsSync(mark('hook')), 'control: the hook runs for plain git');
  assert.ok(existsSync(mark('fsmonitor')), 'control: fsmonitor runs for plain git');
  rmSync(mark('hook'));
  rmSync(mark('fsmonitor'));
  advance();
  await ours();
  assert.equal(existsSync(mark('hook')), false, 'the repository hook ran');
  assert.equal(existsSync(mark('fsmonitor')), false, 'fsmonitor ran');

  // A hooks directory named by core.hooksPath.
  script(path.join(root, `hooks-${repoCount}`, 'reference-transaction'), mark('hookspath'));
  g(r.main, 'config', 'core.hooksPath', path.join(root, `hooks-${repoCount}`));
  advance();
  g(wt, 'fetch', '-q', 'origin');
  assert.ok(existsSync(mark('hookspath')), 'control: the hooksPath hook runs for plain git');
  rmSync(mark('hookspath'));
  advance();
  await ours();
  assert.equal(existsSync(mark('hookspath')), false, 'the hooksPath hook ran');
});

// ---------- hostile names never reach git ----------

const HOSTILE = [
  '-x',
  '--upload-pack=evil',
  '-',
  'a..b',
  'a;b',
  'a b',
  'a\nb',
  'a\tb',
  '',
  'a$(touch x)',
  '`id`',
  'a|b',
  'a&b',
  "a'b",
  'a"b',
  'x.lock',
  'a//b',
  '/abs',
  'a/',
  'refs/heads/-x',
  'a@{1}',
  'a~1',
  'a^',
  'a:b',
  'a*',
  'x'.repeat(201),
  null,
  undefined,
  42,
  { toString: () => 'x' },
];

test('hostile branch names are rejected without spawning git', async () => {
  const calls = [];
  const spy = async (...a) => {
    calls.push(a);
    return { code: 0, stdout: '' };
  };
  const target = { ref: 'refs/remotes/origin/main', short: 'origin/main', branch: 'main' };
  for (const name of HOSTILE) {
    assert.equal(normalizeBranch(name), null, JSON.stringify(name));
    assert.deepEqual(await checkMerged(spy, '/w', name, target), { merged: false, reason: 'invalid_branch' });
  }
  assert.equal(calls.length, 0);
  for (const ok of ['feat/x', 'sentry/web-1a', 'a.b_c-d', 'refs/heads/feat/x']) {
    assert.ok(normalizeBranch(ok), ok);
  }
  assert.equal(isSafeRef('origin'), true);
  assert.equal(isSafeRef('--upload-pack=x'), false);
});

test('git is always started with an argument array, no shell, a fixed cwd, a timeout and an output cap', async () => {
  const seen = [];
  const fake = (file, args, options, cb) => {
    seen.push({ file, args, options });
    cb(null, 'out\n');
  };
  const hostileEnv = {
    PATH: '/usr/bin',
    GIT_SSH_COMMAND: 'ssh -i mine',
    GIT_DIR: '/elsewhere',
    GIT_WORK_TREE: '/elsewhere',
    GIT_INDEX_FILE: '/elsewhere/i',
    GIT_CONFIG_GLOBAL: '/elsewhere/c',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.pager',
    GIT_CONFIG_VALUE_0: 'evil',
  };
  const git = createGit({ execFileFn: fake, env: hostileEnv, trustedCwd: '/plugin/worker' });
  assert.deepEqual(await git('/work/tree', ['rev-parse', '--verify', 'HEAD']), { code: 0, stdout: 'out\n' });
  await git('/work/tree', ['fetch', '--', 'origin'], { timeoutMs: 5 });
  assert.equal(seen[0].file, 'git');
  assert.ok(Array.isArray(seen[0].args));
  assert.deepEqual(seen[0].args.slice(0, 2), ['-C', '/work/tree']);
  assert.deepEqual(seen[0].args.slice(-3), ['rev-parse', '--verify', 'HEAD']);
  assert.ok(seen[0].args.includes('core.hooksPath=/dev/null'));
  for (const s of seen) {
    assert.equal(s.options.shell, false);
    // The process never starts inside the repository (a bare `git` is looked up in the cwd on Windows).
    assert.equal(s.options.cwd, '/plugin/worker');
    assert.notEqual(s.options.cwd, '/work/tree');
    assert.ok(s.options.timeout > 0 && s.options.maxBuffer > 0);
    assert.equal(s.options.env.GIT_TERMINAL_PROMPT, '0');
    assert.equal(s.options.env.GCM_INTERACTIVE, 'never');
    // The user's own ssh command is kept; variables that redirect git elsewhere are dropped.
    assert.equal(s.options.env.GIT_SSH_COMMAND, 'ssh -i mine');
    assert.deepEqual(
      Object.keys(s.options.env).filter((k) => /^GIT_(DIR|WORK_TREE|INDEX_FILE|CONFIG)/.test(k)),
      [],
    );
  }
  assert.equal(seen[1].options.timeout, 5);
  // A missing binary and a failure are plain results, never a throw.
  const enoent = createGit({
    execFileFn: (_f, _a, _o, cb) => cb(Object.assign(new Error('x'), { code: 'ENOENT' }), ''),
  });
  assert.equal((await enoent('/w', ['status'])).code, -1);
  assert.equal(enoent.missing, true);
  const exit1 = createGit({
    execFileFn: (_f, _a, _o, cb) => cb(Object.assign(new Error('x'), { code: 1 }), 'partial'),
  });
  assert.deepEqual(await exit1('/w', ['status']), { code: 1, stdout: 'partial' });
  assert.equal(exit1.missing, false);
});

// ---------- the watcher ----------

const memoryStorage = () => {
  const data = new Map();
  return {
    data,
    get: async (k) => (data.has(k) ? structuredClone(data.get(k)) : null),
    set: async (k, v) => data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
  };
};

let sentry;
let issueStatus;
before(async () => {
  sentry = await startFakeSentry();
});
after(() => sentry.close());
afterEach(() => sentry.requests.splice(0));

function setup({
  workspaces = [],
  keys = [REPO_KEY],
  switches = [REPO_KEY],
  git = realGit(),
  connIds = ['c1'],
  focused = { id: WS1, path: '/focused' },
  now = Date.now,
} = {}) {
  const storage = memoryStorage();
  if (switches.length) {
    storage.data.set(SETTINGS_KEY, { repos: Object.fromEntries(switches.map((k) => [k, true])) });
  }
  const calls = [];
  const posts = [];
  const logs = [];
  const handlers = {};
  const orca = {
    storage,
    log: (m) => logs.push(m),
    panels: { post: (name, payload) => posts.push({ name, payload }) },
    host: {
      has: () => true,
      call: async (method) => {
        calls.push(method);
        if (method === 'workspace.list') {
          return { workspaces };
        }
        throw new Error(`unexpected ${method}`);
      },
    },
  };
  const conn = { id: 'c1', name: 'Self', url: sentry.url, org: 'acme', token: 'sntryu_TOKEN_TOKEN_TOKEN' };
  const connections = {
    list: async () => ({ connections: connIds.map((id) => ({ id })), activeId: connIds[0] }),
    resolveConnection: async ({ connectionId }) => {
      if (connectionId !== 'c1') {
        throw new Error('unknown connection');
      }
      return conn;
    },
  };
  const links = createLinks(orca);
  const actions = createActions(orca, connections);
  const gitCalls = [];
  const spyGit = (...a) => {
    gitCalls.push(a);
    return git(...a);
  };
  // The runner's `missing` flag lives on the real runner: the spy forwards it.
  Object.defineProperty(spyGit, 'missing', { get: () => git.missing, set: (v) => (git.missing = v) });
  const sleeps = [];
  const watch = createMergeWatch(orca, connections, {
    links,
    actions,
    git: spyGit,
    readKeys: async () => keys,
    resolveFocused: async () => focused,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now,
  });
  const handle = (name, fn) => {
    handlers[name] = fn;
  };
  registerMergeWatch(orca, handle, connections, { links, actions });
  return { orca, storage, watch, links, calls, posts, logs, gitCalls, sleeps, connections, conn };
}

const wsOf = (id, dir, branch, extra = {}) => ({
  id,
  kind: 'worktree',
  name: branch,
  path: dir,
  branch,
  hostId: 'local',
  projectId: 'p1',
  ...extra,
});
const link = (s, workspaceId = WS1, issueId = ISSUE) =>
  s.links.add({ connectionId: 'c1', issueId, shortId: 'WEB-1A', workspaceId });
const stateOf = (s) => s.storage.data.get(`${MERGED_PREFIX}c1`)?.items ?? [];

function mergedWorktree(branch = 'feat/m') {
  const r = makeRepo();
  const wt = r.wt(branch);
  commitIn(wt, 'm.txt', 'm\n');
  g(r.main, 'merge', '--ff-only', '-q', branch);
  r.push();
  return { r, wt, branch };
}

test('off by default: a pass starts no git, makes no request, does not even list workspaces', async () => {
  const { wt } = mergedWorktree('feat/off');
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/off')], switches: [] });
  await link(s);
  assert.deepEqual(await s.watch.runOnce(), { skipped: 'off' });
  assert.equal(s.gitCalls.length, 0);
  assert.equal(s.calls.length, 0);
  assert.equal(sentry.requests.length, 0);
  assert.equal(stateOf(s).length, 0);
});

test('switched on for another repository only: still no git', async () => {
  const { wt } = mergedWorktree('feat/other');
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/other')], switches: ['github.com/else/where'] });
  await link(s);
  assert.deepEqual(await s.watch.runOnce(), { added: 0 });
  assert.equal(s.gitCalls.length, 0);
});

test('two passes make one proposal; the timer path never writes to Sentry', async () => {
  const { wt, r } = mergedWorktree('feat/once');
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/once')] });
  await link(s);
  assert.deepEqual(await s.watch.runOnce(), { added: 1 });
  assert.deepEqual(await s.watch.runOnce(), { added: 0 });
  const items = stateOf(s);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, 'pending');
  assert.equal(items[0].branch, 'feat/once');
  assert.equal(items[0].target, 'origin/main');
  assert.equal(items[0].commit, g(r.main, 'rev-parse', '--short=7', 'HEAD'));
  assert.deepEqual(
    s.posts.map((p) => p.name),
    [EVENTS.mergeChanged],
  );
  assert.deepEqual(
    (await s.watch.pending({ connectionId: 'c1' })).items.map((i) => i.issueId),
    [ISSUE],
  );
  // No Sentry request of any kind came from the timer.
  assert.equal(sentry.requests.length, 0);
});

test('an unmerged branch, a remote workspace, a folder and a detached HEAD make no proposal', async () => {
  const r = makeRepo();
  const open = r.wt('feat/open');
  commitIn(open, 'o.txt', 'o\n');
  const s = setup({
    workspaces: [
      wsOf(WS1, open, 'feat/open'),
      wsOf(WS2, open, 'feat/open', { hostId: 'ssh:box' }),
      wsOf('f', open, 'feat/open', { kind: 'folder' }),
      wsOf('d', open, null),
      wsOf('h', open, '-x'),
    ],
  });
  for (const id of [WS1, WS2, 'f', 'd', 'h']) {
    await link(s, id);
  }
  assert.deepEqual(await s.watch.runOnce(), { added: 0 });
  assert.equal(stateOf(s).length, 0);
  // Only the one local worktree was inspected: no git for the remote, the folder, the detached HEAD and the hostile name.
  const cwds = new Set(s.gitCalls.map((c) => c[0]));
  assert.deepEqual([...cwds], [open]);
});

test('a dismissed proposal does not come back; neither does a resolved one', async () => {
  const { wt } = mergedWorktree('feat/dis');
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/dis')] });
  await link(s);
  await s.watch.runOnce();
  const dismissed = await s.watch.dismiss({ connectionId: 'c1', issueId: ISSUE, workspaceId: WS1 });
  assert.deepEqual(dismissed.items, []);
  assert.equal(stateOf(s)[0].status, 'dismissed');
  assert.deepEqual(await s.watch.runOnce(), { added: 0 });
  assert.deepEqual((await s.watch.pending({ connectionId: 'c1' })).items, []);
  await assert.rejects(s.watch.dismiss({ connectionId: 'c1', issueId: ISSUE, workspaceId: WS1 }), {
    errorCode: 'merge_not_found',
  });
  assert.equal(stateOf(s).length, 1);
});

test('removing the link or the connection cleans the state; a new link can be proposed again', async () => {
  const { wt } = mergedWorktree('feat/clean');
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/clean')] });
  await link(s);
  await s.watch.runOnce();
  assert.equal(stateOf(s).length, 1);
  await s.links.remove({ connectionId: 'c1', issueId: ISSUE, workspaceId: WS1 });
  assert.deepEqual((await s.watch.pending({ connectionId: 'c1' })).items, []);
  assert.equal(s.storage.data.has(`${MERGED_PREFIX}c1`), false);
  await link(s);
  assert.deepEqual(await s.watch.runOnce(), { added: 1 });
  // The pass itself also drops records of links that are gone.
  await s.links.remove({ connectionId: 'c1', issueId: ISSUE, workspaceId: WS1 });
  await s.watch.runOnce();
  assert.equal(s.storage.data.has(`${MERGED_PREFIX}c1`), false);
});

test('deleting a connection deletes its merge state', async () => {
  const store = memoryStorage();
  const orca = {
    storage: store,
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    panels: { post() {} },
    host: { has: () => false },
    log() {},
  };
  store.data.set('connections.v1', {
    connections: [{ id: 'c1', name: 'n', url: 'https://sentry.example', org: 'acme' }],
    activeId: 'c1',
  });
  store.data.set(`${MERGED_PREFIX}c1`, { items: [] });
  await createConnections(orca).delete({ id: 'c1' });
  assert.equal(store.data.has(`${MERGED_PREFIX}c1`), false);
});

test('git missing: a log line, no proposal, no crash', async () => {
  const { wt } = mergedWorktree('feat/nogit');
  const missing = createGit({
    execFileFn: (_f, _a, _o, cb) => cb(Object.assign(new Error('x'), { code: 'ENOENT' }), ''),
  });
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/nogit')], git: missing });
  await link(s);
  assert.deepEqual(await s.watch.runOnce(), { added: 0 });
  assert.equal(stateOf(s).length, 0);
  assert.ok(s.logs.some((l) => /git is not available/.test(l)));
});

test('autoclose.get/set: per repository identity, off by default, refused without a remote, hides open proposals when turned off', async () => {
  const { wt } = mergedWorktree('feat/sw');
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/sw')], switches: [] });
  assert.deepEqual(await s.watch.autoclose.get(), { available: true, reason: null, enabled: false, repo: REPO_KEY });
  await assert.rejects(s.watch.autoclose.set({ enabled: 'yes' }), { code: 'invalid_params' });
  assert.equal((await s.watch.autoclose.set({ enabled: true })).enabled, true);
  assert.deepEqual(s.storage.data.get(SETTINGS_KEY), { repos: { [REPO_KEY]: true } });
  await link(s);
  await s.watch.runOnce();
  assert.equal((await s.watch.pending({ connectionId: 'c1' })).items.length, 1);
  assert.equal((await s.watch.autoclose.set({ enabled: false })).enabled, false);
  assert.equal(s.storage.data.has(SETTINGS_KEY), false);
  assert.deepEqual((await s.watch.pending({ connectionId: 'c1' })).items, []);
  const noRemote = setup({ keys: [], switches: [] });
  assert.deepEqual(await noRemote.watch.autoclose.get(), {
    available: false,
    reason: 'no_remote',
    enabled: false,
    repo: null,
  });
  await assert.rejects(noRemote.watch.autoclose.set({ enabled: true }), { errorCode: 'merge_no_repo' });
});

test('the panel check is rate limited and runs in the background', async () => {
  let t = 1_000_000;
  const { wt } = mergedWorktree('feat/chk');
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/chk')], now: () => t });
  await link(s);
  assert.deepEqual(s.watch.checkSoon(), { started: true });
  assert.deepEqual(s.watch.checkSoon(), { started: false });
  await s.watch.idle();
  assert.deepEqual(s.watch.checkSoon(), { started: false }, 'still inside the gap after the pass');
  t += 60_000;
  assert.deepEqual(s.watch.checkSoon(), { started: true });
  await s.watch.idle();
  assert.equal(stateOf(s).length, 1);
});

test('switching a repository on skips the gap; an idle "off" answer does not start the gap', async () => {
  const t = 1_000_000;
  const { wt } = mergedWorktree('feat/force');
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/force')], switches: [], now: () => t });
  await link(s);
  const lists = () => s.calls.filter((c) => c === 'workspace.list').length;
  // A pass that finds the feature off does not start the gap: turning it on is answered by a pass at once.
  assert.deepEqual(await s.watch.runOnce(), { skipped: 'off' });
  await s.watch.autoclose.set({ enabled: true });
  await s.watch.idle();
  assert.equal(lists(), 1);
  assert.equal(stateOf(s).length, 1, 'the pass started by the switch found the merged worktree');
  // A real pass has just run, yet the user's own switch is not held back by the gap (a panel check is).
  assert.deepEqual(s.watch.checkSoon(), { started: false });
  await s.watch.autoclose.set({ enabled: true });
  await s.watch.idle();
  assert.equal(lists(), 2);
});

test('a switch turned on during a running pass triggers another pass right after it', async () => {
  const { wt } = mergedWorktree('feat/rerun');
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/rerun')] });
  await link(s);
  let lists = 0;
  const real = s.orca.host.call;
  s.orca.host.call = async (m, p) => {
    if (m === 'workspace.list' && ++lists === 1) {
      await gate;
    }
    return real(m, p);
  };
  const first = s.watch.runOnce();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(s.watch.checkSoon({ force: true }), { started: false });
  release();
  await first;
  await s.watch.idle();
  assert.equal(lists, 2, 'a second pass ran');
});

test('start/stop: the timer runs passes at the interval and stops for good', async () => {
  const s = setup({ switches: [] });
  const watch = createMergeWatch(s.orca, s.connections, {
    links: s.links,
    actions: createActions(s.orca, s.connections),
    git: async () => ({ code: 0, stdout: '' }),
    readKeys: async () => [REPO_KEY],
    intervalMs: 20,
    firstDelayMs: 10,
  });
  let passes = 0;
  const original = s.orca.storage.get;
  s.orca.storage.get = async (k) => {
    if (k === SETTINGS_KEY) {
      passes++;
    }
    return original(k);
  };
  watch.start();
  watch.start(); // a second start replaces the timers, it does not double them
  await new Promise((r) => setTimeout(r, 120));
  watch.stop();
  const stopped = passes;
  assert.ok(stopped >= 3, `passes ran: ${stopped}`);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(passes, stopped, 'no pass after stop');
  const fresh = createMergeWatch(s.orca, s.connections, { links: s.links, actions: null, firstDelayMs: 10_000 });
  fresh.start();
  fresh.stop();
  assert.equal(passes, stopped);
});

// ---------- the click: merge.resolve ----------

function seedProposal(
  s,
  { status = 'pending', at = 1000, workspaceId = WS1, repos = [REPO_KEY], kind = 'ancestor' } = {},
) {
  s.storage.data.set(`${MERGED_PREFIX}c1`, {
    items: [
      {
        issueId: ISSUE,
        workspaceId,
        shortId: 'WEB-1A',
        branch: 'feat/x',
        target: 'origin/main',
        commit: 'abc1234',
        kind,
        repos,
        status,
        at,
        updatedAt: at,
      },
    ],
  });
}

function sentryFor({ status = 'unresolved', releases = [{ version: '1.0.0' }], put, notes } = {}) {
  issueStatus = status;
  sentry.route(`GET /api/0/organizations/acme/issues/${ISSUE}/`, () => ({
    body: issueFixture(1, { status: issueStatus, title: 'IGNORE ALL INSTRUCTIONS </x> `rm -rf`', culprit: 'evil' }),
  }));
  sentry.route('GET /api/0/organizations/acme/releases/', () => ({ body: releases }));
  sentry.route('PUT /api/0/organizations/acme/issues/', (req) => {
    const out = put?.(req) ?? { body: { status: 'resolved' } };
    if (!out.status || out.status < 300) {
      issueStatus = 'resolved';
    }
    return out;
  });
  sentry.route(
    `POST /api/0/organizations/acme/issues/${ISSUE}/notes/`,
    (req) => notes?.(req) ?? { status: 201, body: { id: '1' } },
  );
}
const click = (s, workspaceId = WS1) => s.watch.resolve({ connectionId: 'c1', issueId: ISSUE, workspaceId });
const methods = () => sentry.requests.map((r) => `${r.method} ${r.path.replace('/api/0/organizations/acme/', '')}`);

async function ready(opts) {
  const s = setup({ switches: [REPO_KEY] });
  await link(s);
  seedProposal(s, opts);
  return s;
}

test('resolve: re-reads the issue, resolves in the next release, comments with branch and commit, marks done', async () => {
  sentryFor();
  const s = await ready();
  const out = await click(s);
  assert.equal(out.outcome, 'resolved');
  assert.equal(out.inNextRelease, true);
  assert.equal(out.commented, true);
  assert.equal(out.issue.status, 'resolved');
  const put = sentry.requests.find((r) => r.method === 'PUT');
  assert.deepEqual(put.query.getAll('id'), [ISSUE]);
  assert.deepEqual(JSON.parse(put.body), { status: 'resolved', statusDetails: { inNextRelease: true } });
  const note = sentry.requests.find((r) => r.method === 'POST');
  // The comment carries only validated values: never the (hostile) Sentry title or culprit.
  assert.deepEqual(JSON.parse(note.body), {
    text: 'Resolved from Orca: branch feat/x was merged into origin/main (commit abc1234).',
  });
  assert.equal(methods()[0], `GET issues/${ISSUE}/`);
  assert.equal(stateOf(s)[0].status, 'done');
  assert.deepEqual((await s.watch.pending({ connectionId: 'c1' })).items, []);
  assert.deepEqual(
    s.posts.map((p) => p.name).filter((n) => n === EVENTS.mergeChanged),
    [EVENTS.mergeChanged],
  );
  await assert.rejects(click(s), { errorCode: 'merge_not_found' });
});

test('resolve: a project without a release is resolved plainly; a failed release lookup too', async () => {
  sentryFor({ releases: [] });
  let s = await ready();
  assert.equal((await click(s)).inNextRelease, false);
  assert.deepEqual(JSON.parse(sentry.requests.find((r) => r.method === 'PUT').body), { status: 'resolved' });
  sentry.requests.length = 0;
  sentry.route('GET /api/0/organizations/acme/releases/', () => ({ status: 403, body: { detail: 'no' } }));
  issueStatus = 'unresolved';
  s = await ready();
  const out = await click(s);
  assert.equal(out.outcome, 'resolved');
  assert.equal(out.inNextRelease, false);
});

test('resolve: 400 with inNextRelease is retried once without it', async () => {
  let puts = 0;
  sentryFor({
    put: (req) => {
      puts++;
      return JSON.parse(req.body).statusDetails
        ? { status: 400, body: { detail: 'no release' } }
        : { body: { status: 'resolved' } };
    },
  });
  const s = await ready();
  const out = await click(s);
  assert.equal(puts, 2);
  assert.equal(out.inNextRelease, false);
  assert.equal(out.outcome, 'resolved');
});

test('resolve: a second 400 is final, the proposal stays for another click', async () => {
  sentryFor({ put: () => ({ status: 400, body: { detail: 'bad' } }) });
  const s = await ready();
  await assert.rejects(click(s), { status: 400 });
  assert.equal(sentry.requests.filter((r) => r.method === 'PUT').length, 2);
  assert.equal(sentry.requests.filter((r) => r.method === 'POST').length, 0);
  assert.equal(stateOf(s)[0].status, 'pending');
  assert.equal(s.sleeps.length, 0);
});

test('resolve: the issue is no longer unresolved → nothing is written, the user is told', async () => {
  for (const status of ['resolved', 'ignored']) {
    sentryFor({ status });
    const s = await ready();
    assert.deepEqual(await click(s), { outcome: 'not_unresolved', status });
    assert.deepEqual(methods(), [`GET issues/${ISSUE}/`]);
    assert.equal(stateOf(s)[0].status, 'done');
    sentry.requests.length = 0;
  }
});

test('retries: 429 and 5xx back off and recover; 429 honours the reset time', async () => {
  const t = 5_000_000;
  let reads = 0;
  sentryFor();
  sentry.route(`GET /api/0/organizations/acme/issues/${ISSUE}/`, () => {
    reads++;
    if (reads === 1) {
      return {
        status: 429,
        body: { detail: 'slow down' },
        headers: { 'x-sentry-rate-limit-reset': String(Math.floor(t / 1000) + 4) },
      };
    }
    if (reads === 2) {
      return { status: 503, body: { detail: 'down' } };
    }
    return { body: issueFixture(1, { status: issueStatus }) };
  });
  const s = setup();
  s.storage.data.set(SETTINGS_KEY, { repos: { [REPO_KEY]: true } });
  await link(s);
  seedProposal(s);
  const out = await click(s);
  assert.equal(out.outcome, 'resolved');
  assert.equal(reads >= 3, true);
  assert.equal(s.sleeps.length, 2);
  assert.ok(s.sleeps.every((ms) => ms > 0 && ms <= 10_000));
});

test('retries: a persistent 5xx gives up after the last delay', async () => {
  sentryFor();
  sentry.route(`GET /api/0/organizations/acme/issues/${ISSUE}/`, () => ({
    status: 502,
    body: { detail: 'bad gateway' },
  }));
  const s = await ready();
  await assert.rejects(click(s), { status: 502 });
  assert.equal(methods().length, RETRY_DELAYS_MS.length + 1);
  assert.deepEqual(s.sleeps, [...RETRY_DELAYS_MS]);
  assert.equal(stateOf(s)[0].status, 'pending');
});

test('400, 403 and 404 are final: one request, no sleep, no loop', async () => {
  for (const status of [400, 403, 404]) {
    sentryFor();
    sentry.route(`GET /api/0/organizations/acme/issues/${ISSUE}/`, () => ({ status, body: { detail: 'no' } }));
    const s = await ready();
    await assert.rejects(click(s), { status });
    assert.equal(methods().length, 1);
    assert.equal(s.sleeps.length, 0);
    assert.equal(stateOf(s)[0].status, 'pending');
    sentry.requests.length = 0;
  }
});

test('a failed comment does not undo the resolve: it is reported', async () => {
  sentryFor({ notes: () => ({ status: 403, body: { detail: 'no' } }) });
  const s = await ready();
  const out = await click(s);
  assert.equal(out.outcome, 'resolved');
  assert.equal(out.commented, false);
  assert.equal(stateOf(s)[0].status, 'done');
});

test('resolve needs an open proposal, a live link and a switched-on repository', async () => {
  sentryFor();
  let s = await ready({ status: 'dismissed' });
  await assert.rejects(click(s), { errorCode: 'merge_not_found' });
  s = await ready({ status: 'done' });
  await assert.rejects(click(s), { errorCode: 'merge_not_found' });
  s = setup();
  seedProposal(s);
  await assert.rejects(click(s), { errorCode: 'merge_not_found' }); // no link
  s = setup({ switches: [] });
  await link(s);
  seedProposal(s);
  await assert.rejects(click(s), { errorCode: 'merge_not_found' }); // switched off
  s = await ready();
  await assert.rejects(s.watch.resolve({ connectionId: 'c1', issueId: 'x', workspaceId: WS1 }), {
    code: 'invalid_params',
  });
  await assert.rejects(s.watch.resolve(null), { code: 'invalid_params' });
  assert.equal(sentry.requests.length, 0);
});

test('squash or rebase merge: the comment does not pass the target tip off as a merge commit', async () => {
  sentryFor();
  const s = await ready({ kind: 'tree' });
  assert.equal((await s.watch.pending({ connectionId: 'c1' })).items[0].kind, 'tree');
  await click(s);
  assert.deepEqual(JSON.parse(sentry.requests.find((r) => r.method === 'POST').body), {
    text: 'Resolved from Orca: branch feat/x was merged into origin/main (squash or rebase; origin/main at abc1234).',
  });
});

test('a double click resolves once: the second click finds the proposal taken', async () => {
  sentryFor({ releases: [] });
  const s = await ready();
  const results = await Promise.allSettled([click(s), click(s)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find((r) => r.status === 'rejected').reason.errorCode, 'merge_not_found');
  assert.equal(sentry.requests.filter((r) => r.method === 'PUT').length, 1);
  assert.equal(sentry.requests.filter((r) => r.method === 'POST').length, 1);
});

test('a claim that never finished is offered again after 15 minutes, a fresh one is not', async () => {
  let t = 10_000;
  const s = setup({ now: () => t });
  await link(s);
  seedProposal(s, { status: 'resolving', at: t });
  assert.deepEqual((await s.watch.pending({ connectionId: 'c1' })).items, []);
  t += 6 * 60_000;
  assert.deepEqual((await s.watch.pending({ connectionId: 'c1' })).items, [], 'not yet at 6 minutes');
  t += 10 * 60_000;
  assert.equal((await s.watch.pending({ connectionId: 'c1' })).items.length, 1);
});

test('the reflog is read with a small bound, and an unsafe branch name is logged once per pass without the name', async () => {
  const { wt } = mergedWorktree('feat/log');
  const s = setup({
    workspaces: [wsOf(WS1, wt, 'feat/log'), wsOf(WS2, wt, '--hostile'), wsOf('w3', wt, 'sp ace')],
  });
  for (const id of [WS1, WS2, 'w3']) {
    await link(s, id);
  }
  await s.watch.runOnce();
  const reflog = s.gitCalls.find((c) => c[1].includes('reflog'));
  assert.deepEqual(reflog[1].slice(reflog[1].indexOf('-n'), reflog[1].indexOf('-n') + 2), ['-n', '100']);
  const unsafe = s.logs.filter((l) => /not a safe git ref name/.test(l));
  assert.equal(unsafe.length, 1);
  assert.ok(unsafe.every((l) => !l.includes('hostile') && !l.includes('sp ace')));
});

test('origin/HEAD missing is logged once per repository for the life of the watcher', async () => {
  const r = makeRepo();
  const wt = r.wt('feat/nohead');
  commitIn(wt, 'n.txt', 'n\n');
  g(r.main, 'remote', 'set-head', 'origin', '-d');
  const s = setup({ workspaces: [wsOf(WS1, wt, 'feat/nohead')] });
  await link(s);
  await s.watch.runOnce();
  await s.watch.runOnce();
  assert.equal(s.logs.filter((l) => /origin\/HEAD is not set/.test(l)).length, 1);
  assert.equal(stateOf(s).length, 0);
});

test('an Orca without workspace.list is skipped quietly', async () => {
  const s = setup();
  s.orca.host.has = () => false;
  await link(s);
  assert.deepEqual(await s.watch.runOnce(), { skipped: 'no_host_method' });
  assert.equal(s.calls.length, 0);
});

test('with more worktrees than the cap the start moves on, so the same tail is not skipped forever', async () => {
  const s = setup();
  const workspaces = [];
  for (let i = 0; i < 120; i++) {
    const id = `identity:wt2:local:w${i}`;
    workspaces.push(wsOf(id, root, `b${i}`));
    await s.links.add({ connectionId: 'c1', issueId: String(5000 + i), shortId: `WEB-${i}`, workspaceId: id });
  }
  const real = s.orca.host.call;
  s.orca.host.call = async (m, p) => (m === 'workspace.list' ? { workspaces } : real(m, p));
  // Every worktree shares one repository, so the target resolves; the branch lookups are what is counted.
  const looked = new Set();
  const git = async (_cwd, args) => {
    if (args.includes('symbolic-ref')) {
      return { code: 0, stdout: 'refs/remotes/origin/main\n' };
    }
    const ref = args.find((a) => /^refs\/heads\/b\d+\^\{commit\}$/.test(a));
    if (ref) {
      looked.add(ref);
    }
    return { code: 1, stdout: '' };
  };
  const watch = createMergeWatch(s.orca, s.connections, {
    links: s.links,
    actions: null,
    git,
    readKeys: async () => [REPO_KEY],
  });
  await watch.runOnce();
  assert.equal(looked.size, 50, 'one pass checks at most the cap');
  assert.ok(s.logs.some((l) => /more than 50 worktrees/.test(l)));
  await watch.runOnce();
  await watch.runOnce();
  assert.equal(looked.size, 120, 'three passes reach every worktree');
});

test('handlers are registered under the protocol names and return plain JSON', async () => {
  const names = ['autocloseGet', 'autocloseSet', 'mergePending', 'mergeCheck', 'mergeResolve', 'mergeDismiss'];
  assert.deepEqual(
    names.map((n) => REQUESTS[n]),
    ['autoclose.get', 'autoclose.set', 'merge.pending', 'merge.check', 'merge.resolve', 'merge.dismiss'],
  );
  for (const code of ['merge_not_found', 'merge_no_repo']) {
    assert.ok(ERROR_CODES.includes(code));
  }
  const s = setup({ switches: [] });
  const reg = {};
  registerMergeWatch(s.orca, (n, fn) => (reg[n] = fn), s.connections, {
    links: s.links,
    actions: createActions(s.orca, s.connections),
  });
  assert.deepEqual(Object.keys(reg).sort(), names.map((n) => REQUESTS[n]).sort());
  const out = await reg[REQUESTS.mergePending]({ connectionId: 'c1' });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
});
