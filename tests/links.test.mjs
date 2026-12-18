import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConnections } from '../worker/connections.mjs';
import { createLinks, LINKS_PREFIX, MAX_LINKS, registerLinks } from '../worker/links.mjs';
import { REGRESSION_PREFIX } from '../worker/notify.mjs';
import { REQUESTS } from '../worker/protocol.mjs';

const WS1 = 'identity:wt2:local:11111111-1111-4111-8111-111111111111';
const WS2 = 'identity:wt2:local:22222222-2222-4222-8222-222222222222';

const memoryStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: async (k) => (data.has(k) ? structuredClone(data.get(k)) : null),
    set: async (k, v) => data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
  };
};

/** Fake orca whose focused workspace is `focus` (an entry of `workspaces`), or none when focus is null. */
function fakeOrca({ focus = { id: WS1, hostId: 'local' }, storage = memoryStorage() } = {}) {
  const handlers = {};
  const workspaces = [
    { id: WS1, name: 'orc-48', path: '/w/orc-48', branch: 'orc-48', hostId: 'local' },
    { id: WS2, name: 'orc-49', path: '/w/orc-49', branch: 'orc-49', hostId: 'local' },
    { id: 'identity:wt2:ssh:33333333', name: 'remote', path: '/r', branch: 'remote', hostId: 'ssh-1' },
  ];
  const orca = {
    storage,
    host: {
      has: () => true,
      call: async (method) => {
        if (method === 'workspace.readContext') {
          return focus ? { workspaceId: focus.id, displayName: 'x', branch: 'x' } : null;
        }
        if (method === 'workspace.list') {
          return { workspaces };
        }
        throw new Error(`unexpected ${method}`);
      },
    },
    log() {},
  };
  const handle = (name, fn) => {
    handlers[name] = fn;
  };
  return { orca, handlers, handle, storage };
}

const conns = (ids = ['c1', 'c2']) => ({
  list: async () => ({ connections: ids.map((id) => ({ id })), activeId: ids[0] }),
});
const rejects = (p, code) =>
  assert.rejects(p, (e) => {
    assert.equal(e.errorCode ?? e.code, code);
    return true;
  });

test('links store: add / list / remove, one record per (issue, workspace), createdAt kept on repeat', async () => {
  const storage = memoryStorage();
  let t = 1000;
  const links = createLinks({ storage }, { now: () => t });
  const a = await links.add({ connectionId: 'c1', issueId: '10', shortId: 'WEB-1', workspaceId: WS1 });
  assert.deepEqual(a, {
    items: [{ issueId: '10', shortId: 'WEB-1', workspaceId: WS1, createdAt: 1000 }],
    added: true,
  });
  t = 2000;
  const repeat = await links.add({ connectionId: 'c1', issueId: '10', shortId: 'WEB-1', workspaceId: WS1 });
  assert.equal(repeat.added, false);
  await links.add({ connectionId: 'c1', issueId: '10', shortId: 'WEB-1', workspaceId: WS2 });
  await links.add({ connectionId: 'c1', issueId: 11, shortId: 'WEB-2', workspaceId: WS1 });
  const all = await links.list({ connectionId: 'c1' });
  assert.equal(all.items.length, 3, 'one issue in two workspaces, one workspace with two issues');
  assert.equal(all.items[0].createdAt, 1000, 'a repeated add does not touch the record');
  assert.deepEqual(
    (await links.list({ connectionId: 'c1', workspaceId: WS1 })).items.map((r) => r.issueId),
    ['10', '11'],
  );
  assert.deepEqual(await links.list({ connectionId: 'c2' }), { items: [] }, 'another connection has its own record');
  assert.deepEqual(await links.issueIds('c1'), ['10', '11']);

  const left = await links.remove({ connectionId: 'c1', issueId: '10', workspaceId: WS1 });
  assert.deepEqual(
    left.items.map((r) => `${r.issueId}@${r.workspaceId === WS1 ? 1 : 2}`),
    ['10@2', '11@1'],
  );
  assert.equal(left.removed, true);
  const absent = await links.remove({ connectionId: 'c1', issueId: '99', workspaceId: WS1 }); // absent: not an error
  assert.equal(absent.removed, false);
  await links.remove({ connectionId: 'c1', issueId: '10', workspaceId: WS2 });
  await links.remove({ connectionId: 'c1', issueId: '11', workspaceId: WS1 });
  assert.equal(storage.data.has(`${LINKS_PREFIX}c1`), false, 'an empty record is deleted');
});

test('links store: the record holds ids only — no titles, tokens or paths; junk in storage is dropped', async () => {
  const storage = memoryStorage({
    [`${LINKS_PREFIX}c1`]: {
      items: [
        { issueId: '5', shortId: 'WEB-5', workspaceId: WS1, createdAt: 1, title: 'Secret title', path: '/Users/x' },
        { issueId: '5', shortId: 'WEB-5', workspaceId: WS1, createdAt: 2 },
        { issueId: 'x', shortId: 'WEB-6', workspaceId: WS1, createdAt: 1 },
        { issueId: '7', shortId: '../etc', workspaceId: WS1, createdAt: 1 },
        { issueId: '8', shortId: 'WEB-8', workspaceId: 'a b', createdAt: 1 },
        { issueId: '9', shortId: 'WEB-9', workspaceId: WS1, createdAt: 'now' },
        null,
      ],
    },
  });
  const links = createLinks({ storage });
  assert.deepEqual((await links.list({ connectionId: 'c1' })).items, [
    { issueId: '5', shortId: 'WEB-5', workspaceId: WS1, createdAt: 1 },
  ]);
  await links.add({ connectionId: 'c1', issueId: '6', shortId: 'WEB-6', workspaceId: WS1 });
  const text = JSON.stringify(storage.data.get(`${LINKS_PREFIX}c1`));
  for (const bad of ['Secret title', '/Users/x', 'title', 'path', 'token']) {
    assert.ok(!text.includes(bad), `stored record has no "${bad}"`);
  }
  assert.deepEqual(Object.keys(storage.data.get(`${LINKS_PREFIX}c1`)), ['items']);
});

test('links store: every input is validated', async () => {
  const links = createLinks({ storage: memoryStorage() });
  const ok = { connectionId: 'c1', issueId: '1', shortId: 'WEB-1', workspaceId: WS1 };
  for (const bad of [
    { connectionId: '' },
    { connectionId: 5 },
    { connectionId: 'x'.repeat(101) },
    { issueId: 'abc' },
    { issueId: '1/../2' },
    { issueId: '' },
    { issueId: '1'.repeat(21) },
    { issueId: null },
    { shortId: '' },
    { shortId: 'WEB 1' },
    { shortId: 'x'.repeat(65) },
    { shortId: 12 },
    { workspaceId: '' },
    { workspaceId: 'a/b' },
    { workspaceId: 'x'.repeat(201) },
    { workspaceId: null },
  ]) {
    await rejects(links.add({ ...ok, ...bad }), 'invalid_params');
  }
  await rejects(links.remove({ ...ok, issueId: 'x' }), 'invalid_params');
  await rejects(links.list({ connectionId: 'c1', workspaceId: 'a b' }), 'invalid_params');
  await rejects(links.list({}), 'invalid_params');
  assert.deepEqual(await links.list({ connectionId: 'c1' }), { items: [] }, 'nothing was stored');
});

test('links store: at most MAX_LINKS per connection — a new one is refused, nothing old is dropped; a repeat still works', async () => {
  const storage = memoryStorage({
    [`${LINKS_PREFIX}c1`]: {
      items: Array.from({ length: MAX_LINKS }, (_, i) => ({
        issueId: String(i + 1),
        shortId: `WEB-${i + 1}`,
        workspaceId: WS1,
        createdAt: i,
      })),
    },
  });
  const links = createLinks({ storage });
  await rejects(links.add({ connectionId: 'c1', issueId: '99999', shortId: 'WEB-X', workspaceId: WS1 }), 'links_limit');
  assert.equal((await links.list({ connectionId: 'c1' })).items.length, MAX_LINKS);
  await links.add({ connectionId: 'c1', issueId: '1', shortId: 'WEB-1', workspaceId: WS1 });
  await links.add({ connectionId: 'c2', issueId: '99999', shortId: 'WEB-X', workspaceId: WS1 }); // another connection has its own cap
});

test('links store: parallel writes are serialized — none is lost', async () => {
  const storage = memoryStorage();
  // A slow storage widens the read-modify-write window.
  const slowSet = storage.set;
  storage.set = async (k, v) => {
    await new Promise((r) => setTimeout(r, 5));
    return slowSet(k, v);
  };
  const links = createLinks({ storage });
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      links.add({ connectionId: 'c1', issueId: String(i + 1), shortId: `WEB-${i + 1}`, workspaceId: WS1 }),
    ),
  );
  assert.equal((await links.list({ connectionId: 'c1' })).items.length, 20);
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      links.remove({ connectionId: 'c1', issueId: String(i + 1), workspaceId: WS1 }),
    ),
  );
  assert.deepEqual(await links.list({ connectionId: 'c1' }), { items: [] });
});

test('links handlers: add links the FOCUSED workspace (a workspaceId in the input is ignored); every answer has `current`', async () => {
  const f = fakeOrca();
  registerLinks(f.orca, f.handle, conns());
  const added = await f.handlers[REQUESTS.linksAdd]({
    connectionId: 'c1',
    issueId: '10',
    shortId: 'WEB-1',
    workspaceId: WS2,
  });
  assert.equal(added.current, WS1);
  assert.deepEqual(
    added.items.map((r) => [r.issueId, r.workspaceId]),
    [['10', WS1]],
  );
  assert.equal(added.added, true);
  const again = await f.handlers[REQUESTS.linksAdd]({ connectionId: 'c1', issueId: '10', shortId: 'WEB-1' });
  assert.equal(again.added, false, 'a repeat says nothing was added');
  const listed = await f.handlers[REQUESTS.linksList]({ connectionId: 'c1' });
  assert.deepEqual(listed, { items: added.items, current: added.current });
  assert.deepEqual(await f.handlers[REQUESTS.linksList]({ connectionId: 'c1', workspaceId: WS2 }), {
    items: [],
    current: WS1,
  });
  const removed = await f.handlers[REQUESTS.linksRemove]({ connectionId: 'c1', issueId: '10' });
  assert.deepEqual(
    removed,
    { items: [], removed: true, current: WS1 },
    'remove without workspaceId unlinks the focused workspace',
  );
  const nothing = await f.handlers[REQUESTS.linksRemove]({ connectionId: 'c1', issueId: '10' });
  assert.equal(nothing.removed, false, 'nothing to unlink is reported, not hidden');
});

test('links handlers: remove with an explicit workspaceId drops that link only', async () => {
  const f = fakeOrca();
  const links = registerLinks(f.orca, f.handle, conns());
  await links.add({ connectionId: 'c1', issueId: '10', shortId: 'WEB-1', workspaceId: WS2 });
  await f.handlers[REQUESTS.linksAdd]({ connectionId: 'c1', issueId: '10', shortId: 'WEB-1' });
  const res = await f.handlers[REQUESTS.linksRemove]({ connectionId: 'c1', issueId: '10', workspaceId: WS2 });
  assert.deepEqual(
    res.items.map((r) => r.workspaceId),
    [WS1],
  );
});

test('links handlers: a remote-host workspace is refused with workspace_remote; no focused workspace — workspace_not_found; list still works', async () => {
  const remote = fakeOrca({ focus: { id: 'identity:wt2:ssh:33333333' } });
  registerLinks(remote.orca, remote.handle, conns());
  await rejects(
    remote.handlers[REQUESTS.linksAdd]({ connectionId: 'c1', issueId: '1', shortId: 'WEB-1' }),
    'workspace_remote',
  );
  assert.deepEqual(await remote.handlers[REQUESTS.linksList]({ connectionId: 'c1' }), { items: [], current: null });

  const none = fakeOrca({ focus: null });
  registerLinks(none.orca, none.handle, conns());
  await rejects(
    none.handlers[REQUESTS.linksAdd]({ connectionId: 'c1', issueId: '1', shortId: 'WEB-1' }),
    'workspace_not_found',
  );
  assert.equal(none.storage.data.size, 0, 'nothing was stored');
});

test('links handlers: an unknown connection and bad input are refused before anything is stored', async () => {
  const f = fakeOrca();
  registerLinks(f.orca, f.handle, conns(['c1']));
  await rejects(
    f.handlers[REQUESTS.linksAdd]({ connectionId: 'zzz', issueId: '1', shortId: 'WEB-1' }),
    'connection_not_found',
  );
  await rejects(f.handlers[REQUESTS.linksAdd](undefined), 'invalid_params');
  await rejects(
    f.handlers[REQUESTS.linksAdd]({ connectionId: 'c1', issueId: 'x', shortId: 'WEB-1' }),
    'invalid_params',
  );
  await rejects(
    f.handlers[REQUESTS.linksRemove]({ connectionId: 'c1', issueId: '1', workspaceId: '../x' }),
    'invalid_params',
  );
  await rejects(f.handlers[REQUESTS.linksList](undefined), 'invalid_params');
  assert.equal(f.storage.data.size, 0);
});

test('connections.delete drops the links and the regression state of that connection only', async () => {
  const storage = memoryStorage({
    'connections.v1': {
      connections: [
        { id: 'c1', name: 'A', url: 'https://a.example', org: 'a' },
        { id: 'c2', name: 'B', url: 'https://b.example', org: 'b' },
      ],
      activeId: 'c1',
    },
    [`${LINKS_PREFIX}c1`]: { items: [{ issueId: '1', shortId: 'A-1', workspaceId: WS1, createdAt: 1 }] },
    [`${LINKS_PREFIX}c2`]: { items: [{ issueId: '2', shortId: 'B-2', workspaceId: WS1, createdAt: 1 }] },
    [`${REGRESSION_PREFIX}c1`]: { known: { 1: true } },
    [`${REGRESSION_PREFIX}c2`]: { known: { 2: false } },
  });
  const orca = {
    storage,
    secrets: { get: async () => 't', set: async () => {}, delete: async () => {} },
    panels: { post() {} },
    host: { has: () => false },
    log() {},
  };
  await createConnections(orca).delete({ id: 'c1' });
  assert.equal(storage.data.has(`${LINKS_PREFIX}c1`), false);
  assert.equal(storage.data.has(`${LINKS_PREFIX}c2`), true);
  assert.equal(storage.data.has(`${REGRESSION_PREFIX}c1`), false);
  assert.equal(storage.data.has(`${REGRESSION_PREFIX}c2`), true);
});
