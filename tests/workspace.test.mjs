import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { EVENTS, REQUESTS } from '../worker/protocol.mjs';
import {
  MARKER,
  excludeMarker,
  gitExcludePath,
  markerContent,
  openTab,
  registerTab,
  resolveWorkspace,
} from '../worker/workspace.mjs';

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-sentry-ws-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Fake orca: the focused workspace is `root`; `editorFails` is how many first editor.open calls fail. */
function fakeOrca(root, { ctx, workspaces, editorFails = 0, listFails = false, has = () => true } = {}) {
  const calls = [];
  const posts = [];
  const logs = [];
  const orca = {
    host: {
      has,
      call: async (method, params) => {
        calls.push({ method, params });
        if (method === 'workspace.readContext') {
          return ctx === undefined
            ? { workspaceId: 'ws-1', displayName: 'orc-6', branch: 'orc-6', terminals: [] }
            : ctx;
        }
        if (method === 'workspace.list') {
          if (listFails) {
            throw new Error('host down');
          }
          return {
            workspaces: workspaces ?? [
              { id: 'ws-1', kind: 'worktree', name: 'orc-6', path: root, branch: 'orc-6', hostId: 'local' },
            ],
            truncated: false,
          };
        }
        if (method === 'editor.open') {
          if (editorFails-- > 0) {
            throw new Error('busy');
          }
          return { opened: true };
        }
        throw new Error(`unexpected ${method}`);
      },
    },
    panels: { post: (name, payload) => posts.push({ name, payload }) },
    log: (m) => logs.push(m),
  };
  return { orca, calls, posts, logs };
}

/** A git-like directory (has HEAD); otherwise exclude is skipped. */
async function gitDirAt(dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'HEAD'), 'ref: refs/heads/main\n');
}

const noSleep = { sleep: async () => {} };
const opens = (calls) => calls.filter((c) => c.method === 'editor.open');

test('workspace: .git directory: marker written, exclude appended exactly once, editor.open with a relative path', async (t) => {
  const root = await tempDir(t);
  await gitDirAt(path.join(root, '.git'));
  await mkdir(path.join(root, '.git', 'info'));
  await writeFile(
    path.join(root, '.git', 'info', 'exclude'),
    '# git ls-files --others --exclude-from=.git/info/exclude\n.DS_Store',
  );
  const f = fakeOrca(root);

  // Without connectionId (status bar, command): null, the tab stays on its own connection, activeId is not substituted.
  const out = await openTab(f.orca, { issueId: '42' }, noSleep);
  assert.deepEqual(out, { opened: true, path: path.join(root, MARKER) });
  assert.equal(await readFile(path.join(root, MARKER), 'utf8'), '{"connectionId":null,"issueId":"42"}\n');
  assert.deepEqual(opens(f.calls)[0].params, { workspaceId: 'ws-1', path: 'Sentry.sentry' });
  assert.deepEqual(f.posts, [
    { name: EVENTS.tabShow, payload: { workspaceId: 'ws-1', connectionId: null, issueId: '42' } },
  ]);

  // Repeat with another issue and an explicit connection: the marker is updated, exclude does not grow.
  await openTab(f.orca, { issueId: '7', connectionId: 'conn-b' }, noSleep);
  assert.equal(await readFile(path.join(root, MARKER), 'utf8'), '{"connectionId":"conn-b","issueId":"7"}\n');
  const exclude = await readFile(path.join(root, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude, '# git ls-files --others --exclude-from=.git/info/exclude\n.DS_Store\nSentry.sentry\n');
  assert.equal(opens(f.calls).length, 2);
});

test('workspace: .git file (worktree): exclude in the common directory via gitdir → commondir', async (t) => {
  const base = await tempDir(t);
  const common = path.join(base, 'main', '.git');
  const gitDir = path.join(common, 'worktrees', 'orc-6');
  const root = path.join(base, 'orc-6');
  await gitDirAt(common);
  await gitDirAt(gitDir);
  await mkdir(root);
  await writeFile(path.join(gitDir, 'commondir'), '../..\n');
  await writeFile(path.join(root, '.git'), `gitdir: ${gitDir}\n`);

  assert.equal(await gitExcludePath(root), path.join(common, 'info', 'exclude'));
  // In parallel: both read exclude without the line, only one must append it.
  await Promise.all([openTab(fakeOrca(root).orca, {}, noSleep), openTab(fakeOrca(root).orca, {}, noSleep)]);
  assert.equal(
    await readFile(path.join(common, 'info', 'exclude'), 'utf8'),
    'Sentry.sentry\n',
    'info/ created, a single line',
  );
  assert.equal(await readFile(path.join(root, MARKER), 'utf8'), '{"connectionId":null,"issueId":null}\n');

  // A relative gitdir and a gitdir without commondir are their own common directory.
  await writeFile(path.join(root, '.git'), 'gitdir: ../main/.git/worktrees/orc-6\n');
  assert.equal(await gitExcludePath(root), path.join(common, 'info', 'exclude'));
  await rm(path.join(gitDir, 'commondir'));
  assert.equal(await gitExcludePath(root), path.join(gitDir, 'info', 'exclude'));
});

test('workspace: without .git the marker is written, no errors and no exclude', async (t) => {
  const root = await tempDir(t);
  const f = fakeOrca(root);
  assert.equal(await gitExcludePath(root), null);
  assert.equal(await excludeMarker(root), false);
  await openTab(f.orca, {}, noSleep);
  assert.equal(await readFile(path.join(root, MARKER), 'utf8'), '{"connectionId":null,"issueId":null}\n');
  assert.deepEqual(f.logs, []);
});

test('workspace: exclude already contains the marker (incl. /Sentry.sentry), not appended', async (t) => {
  const root = await tempDir(t);
  await gitDirAt(path.join(root, '.git'));
  await mkdir(path.join(root, '.git', 'info'));
  await writeFile(path.join(root, '.git', 'info', 'exclude'), '/Sentry.sentry\n');
  assert.equal(await excludeMarker(root), false);
  assert.equal(await readFile(path.join(root, '.git', 'info', 'exclude'), 'utf8'), '/Sentry.sentry\n');
});

test('workspace: resolve: id from readContext, then unambiguous name+branch; otherwise a clear error', async (t) => {
  const root = await tempDir(t);
  const ws = (id, extra = {}) => ({
    id,
    kind: 'worktree',
    name: 'orc-6',
    path: root,
    branch: 'orc-6',
    hostId: 'local',
    ...extra,
  });
  const ctx = { workspaceId: 'other-id', displayName: 'orc-6', branch: 'orc-6', terminals: [] };

  assert.deepEqual(await resolveWorkspace(fakeOrca(root, { ctx, workspaces: [ws('ws-9')] }).orca), {
    id: 'ws-9',
    path: root,
    contextId: 'other-id',
  });
  const reject = (opts, code) =>
    assert.rejects(
      resolveWorkspace(fakeOrca(root, opts).orca),
      (e) => e.errorCode === code && e.message.startsWith(`[${code}] `),
    );
  await reject({ ctx, workspaces: [ws('a'), ws('b')] }, 'workspace_not_found'); // two matches: do not guess
  await reject({ ctx: null }, 'workspace_not_found');
  await reject({ ctx, workspaces: [] }, 'workspace_not_found');
  await reject({ has: (m) => m !== 'workspace.list' }, 'workspace_not_found');
  await reject({ workspaces: [ws('ws-1', { hostId: 'ssh:box' })] }, 'workspace_remote');
  await reject({ listFails: true }, 'workspace_not_found'); // a workspace.list error also comes with a code
  assert.equal(
    (await resolveWorkspace(fakeOrca(root, { workspaces: [ws('ws-1', { hostId: null })] }).orca)).id,
    'ws-1',
  );
});

test('workspace: workspace not found, no file is created anywhere', async (t) => {
  const root = await tempDir(t);
  const f = fakeOrca(root, { ctx: null });
  await assert.rejects(openTab(f.orca, {}, noSleep), /workspace_not_found/);
  await assert.rejects(readFile(path.join(root, MARKER)), { code: 'ENOENT' });
  assert.deepEqual(opens(f.calls), []);
});

test('workspace: editor.open missed: one retry; two misses give tab_open_failed', async (t) => {
  const root = await tempDir(t);
  const once = fakeOrca(root, { editorFails: 1 });
  assert.equal((await openTab(once.orca, {}, noSleep)).opened, true);
  assert.equal(opens(once.calls).length, 2);

  const twice = fakeOrca(root, { editorFails: 2 });
  await assert.rejects(openTab(twice.orca, {}, noSleep), (e) => e.errorCode === 'tab_open_failed');
  assert.deepEqual(twice.posts, [], 'tab.show only after opening');
});

test('workspace: markerContent: id strings only, everything else null', () => {
  assert.equal(markerContent({ connectionId: 'c', issueId: '1' }), '{"connectionId":"c","issueId":"1"}\n');
  assert.equal(markerContent({ connectionId: '', issueId: 5 }), '{"connectionId":null,"issueId":null}\n');
  assert.equal(markerContent(), '{"connectionId":null,"issueId":null}\n');
});

test('workspace: registerTab: the tab.open handler and the openTab command with a result string', async (t) => {
  const root = await tempDir(t);
  const handlers = {};
  const commands = {};
  const f = fakeOrca(root);
  f.orca.commands = { register: (id, fn) => (commands[id] = fn) };
  const text = { t: (key) => `t:${key}`, errorText: (e) => `err:${e.errorCode}` };
  registerTab(f.orca, (name, fn) => (handlers[name] = fn), text);

  assert.deepEqual(Object.keys(handlers), [REQUESTS.tabOpen]);
  const out = await handlers[REQUESTS.tabOpen]({ issueId: '3' });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'response is plain JSON');
  assert.equal(await commands.openTab(), 't:tab.opened');

  const lost = fakeOrca(root, { ctx: null });
  lost.orca.commands = { register: (id, fn) => (commands[id] = fn) };
  registerTab(lost.orca, () => {}, text);
  assert.equal(await commands.openTab(), 'err:workspace_not_found');
});

test('workspace: a marker that is a link or directory is not overwritten: marker_not_file, the tab is not opened', async (t) => {
  const root = await tempDir(t);
  const target = path.join(root, 'zshrc');
  await writeFile(target, 'export SECRET=1\n');
  await symlink(target, path.join(root, MARKER));
  const f = fakeOrca(root);
  await assert.rejects(openTab(f.orca, { issueId: '1' }, noSleep), (e) => e.errorCode === 'marker_not_file');
  assert.equal(await readFile(target, 'utf8'), 'export SECRET=1\n', 'the link target is untouched');
  assert.deepEqual(opens(f.calls), []);

  // A dangling link (no target): we do not create a file through it either.
  await rm(path.join(root, MARKER));
  await symlink(path.join(root, 'nowhere'), path.join(root, MARKER));
  await assert.rejects(openTab(f.orca, {}, noSleep), (e) => e.errorCode === 'marker_not_file');
  await assert.rejects(readFile(path.join(root, 'nowhere')), { code: 'ENOENT' });

  await rm(path.join(root, MARKER));
  await mkdir(path.join(root, MARKER));
  await assert.rejects(openTab(f.orca, {}, noSleep), (e) => e.errorCode === 'marker_not_file');
});

test('workspace: gitdir pointing to a nonexistent path or non-git: exclude skipped, no extra directories', async (t) => {
  const base = await tempDir(t);
  const root = path.join(base, 'ws');
  await mkdir(root);
  await writeFile(path.join(root, '.git'), 'gitdir: ../gone/.git/worktrees/ws\n');
  const f = fakeOrca(root);
  await openTab(f.orca, {}, noSleep);
  assert.equal(await readFile(path.join(root, MARKER), 'utf8'), '{"connectionId":null,"issueId":null}\n');
  assert.deepEqual((await readdir(base)).sort(), ['ws']);
  assert.deepEqual(f.logs, []);

  // gitdir exists, but commondir leads to a directory without HEAD: info/ is not created there.
  const gitDir = path.join(base, 'gd');
  await gitDirAt(gitDir);
  await mkdir(path.join(base, 'plain'));
  await writeFile(path.join(gitDir, 'commondir'), '../plain\n');
  await writeFile(path.join(root, '.git'), `gitdir: ${gitDir}\n`);
  assert.equal(await gitExcludePath(root), null);
  assert.equal(await excludeMarker(root), false);
  assert.deepEqual(await readdir(path.join(base, 'plain')), []);
});
