import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { ACTIONS_LOOKUP_TTL_MS, createActions } from '../worker/actions.mjs';
import activate, { deactivate } from '../worker/main.mjs';
import { EVENTS, REQUESTS } from '../worker/protocol.mjs';
import { issueFixture, issueStore, memberFixture, startFakeSentry, teamFixture } from './helpers/fake-sentry.mjs';

const TOKEN = 'sntryu_ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';
const ISSUES = '/api/0/organizations/acme/issues/';
const MEMBERS = [memberFixture(1), memberFixture(2), memberFixture(3, { user: null, email: 'invited@example.com' })];
const TEAMS = [teamFixture(1), teamFixture(2)];

let sentry;
let store;
before(async () => {
  sentry = await startFakeSentry();
  sentry.route('GET /api/0/organizations/acme/members/', () => ({ body: MEMBERS }));
  sentry.route('GET /api/0/organizations/acme/teams/', () => ({ body: TEAMS }));
  sentry.route('GET /api/0/users/me/', () => ({ body: { id: '41', name: 'User 1', username: 'user1', emails: [] } }));
});
beforeEach(() => {
  store = issueStore(sentry, {
    issues: [
      issueFixture(1, { hasSeen: false }),
      issueFixture(2, { hasSeen: false }),
      issueFixture(3, { hasSeen: false }),
    ],
    members: MEMBERS,
    teams: TEAMS,
  });
  sentry.requests.length = 0;
});
after(async () => {
  await sentry.close();
});
afterEach(() => {
  // Ticket invariant for the whole file: no PUT without id, or Sentry would update all issues matching the filter.
  for (const r of sentry.requests.filter((x) => x.method === 'PUT')) {
    assert.ok(r.query.getAll('id').length > 0, `PUT without id: ${r.path}?${r.query}`);
  }
  deactivate();
});

async function setup() {
  const handlers = {};
  const posts = [];
  const store = new Map();
  const secrets = new Map();
  activate({
    panels: {
      handle: (name, fn) => {
        handlers[name] = fn;
      },
      post: (name, payload) => posts.push({ name, payload }),
    },
    commands: { register() {} },
    events: { on() {} },
    host: { has: () => true, call: async (m) => (m === 'secrets.protection' ? { status: 'os-keyring' } : {}) },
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
    log() {},
  });
  const call = async (name, input) => {
    const out = await handlers[name](input, {});
    const text = JSON.stringify(out);
    assert.deepEqual(JSON.parse(text), out, `${name}: response is plain JSON`);
    assert.ok(Buffer.byteLength(text) <= 960 * 1024, `${name}: response ≤ 960 KiB`);
    assert.ok(!text.includes(TOKEN), `${name}: token in the response`);
    return out;
  };
  const { id } = await call(REQUESTS.connectionsSave, { name: 'Prod', url: sentry.url, org: 'acme', token: TOKEN });
  posts.length = 0;
  sentry.requests.length = 0;
  return { call, id, posts };
}

const puts = () => sentry.requests.filter((r) => r.method === 'PUT');

// Action mapping table from the ORC-7 criteria: patch → what is visible in the issue after re-reading.
const ACTIONS = [
  ['Resolve', { status: 'resolved' }, (it) => it.status === 'resolved' && it.substatus === null],
  [
    'Resolve in next release',
    { status: 'resolved', statusDetails: { inNextRelease: true } },
    (it) => it.status === 'resolved',
  ],
  [
    'Archive until escalating',
    { status: 'ignored', substatus: 'archived_until_escalating' },
    (it) => it.status === 'ignored' && it.substatus === 'archived_until_escalating',
  ],
  [
    'Archive forever',
    { status: 'ignored', substatus: 'archived_forever' },
    (it) => it.status === 'ignored' && it.substatus === 'archived_forever',
  ],
  [
    'Archive for 24 h',
    { status: 'ignored', statusDetails: { ignoreDuration: 1440 } },
    (it) => it.status === 'ignored' && it.substatus === 'archived_until_condition_met',
  ],
  ['Unresolve', { status: 'unresolved' }, (it) => it.status === 'unresolved' && it.substatus === 'ongoing'],
  ['Assign to user', { assignedTo: 'user:42' }, (it) => it.assignedTo?.type === 'user' && it.assignedTo.id === '42'],
  ['Assign to team', { assignedTo: 'team:71' }, (it) => it.assignedTo?.type === 'team' && it.assignedTo.id === '71'],
  ['Unassign', { assignedTo: '' }, (it) => it.assignedTo === null],
  ['Bookmark', { isBookmarked: true }, (it) => it.isBookmarked === true],
  ['Remove bookmark', { isBookmarked: false }, (it) => it.isBookmarked === false],
  ['Mark as seen', { hasSeen: true }, (it) => it.hasSeen === true],
];

for (const [name, patch, check] of ACTIONS) {
  test(`issues.update: ${name} → PUT ?id=… with body ${JSON.stringify(patch)}`, async () => {
    const { call, id } = await setup();
    const out = await call(REQUESTS.issuesUpdate, { connectionId: id, ids: ['1001'], patch });
    const [put] = puts();
    assert.equal(puts().length, 1);
    assert.equal(put.path, ISSUES);
    assert.deepEqual(put.query.getAll('id'), ['1001']);
    assert.equal([...put.query.keys()].length, 1, 'only id in the query');
    assert.match(put.headers['content-type'], /^application\/json/);
    assert.equal(put.headers.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(JSON.parse(put.body), patch);
    assert.equal(out.updated.length, 1);
    assert.equal(out.updated[0].id, '1001');
    assert.ok(check(out.updated[0]), `${name}: ${JSON.stringify(out.updated[0])}`);
  });
}

test('issues.update: several ids → ?id=A&id=B, updated in issues.get format, issues.changed { ids } event', async () => {
  const { call, id, posts } = await setup();
  const out = await call(REQUESTS.issuesUpdate, {
    connectionId: id,
    ids: ['1001', '1002', '1001'],
    patch: { hasSeen: true },
  });
  assert.equal(sentry.requests[0].method, 'PUT');
  assert.equal(sentry.requests[0].path, ISSUES);
  assert.equal(`${sentry.requests[0].query}`, 'id=1001&id=1002');
  assert.deepEqual(
    out.updated.map((it) => [it.id, it.hasSeen]),
    [
      ['1001', true],
      ['1002', true],
    ],
  );
  const details = await call(REQUESTS.issuesGet, { connectionId: id, id: '1002' });
  assert.deepEqual(Object.keys(out.updated[1]).sort(), Object.keys(details).sort());
  assert.deepEqual(posts, [{ name: EVENTS.issuesChanged, payload: { ids: ['1001', '1002'], connectionId: id } }]);
  assert.equal(store.issues.get('1003').hasSeen, false, 'issues not listed are untouched');
});

test('issues.update: ids: [] and other invalid input → invalid_params before any request', async () => {
  const { call, id, posts } = await setup();
  const bad = [
    { ids: [], patch: { hasSeen: true } },
    { patch: { hasSeen: true } },
    { ids: '1001', patch: { hasSeen: true } },
    { ids: ['ACME-1'], patch: { hasSeen: true } },
    { ids: ['1001&id=1002'], patch: { hasSeen: true } },
    { ids: ['1001'] },
    { ids: ['1001'], patch: {} },
    { ids: ['1001'], patch: { merge: 1 } },
    { ids: ['1001'], patch: { discard: true } },
    { ids: ['1001'], patch: { priority: 'high' } },
    { ids: ['1001'], patch: { status: 'deleted' } },
    { ids: ['1001'], patch: { substatus: 'archived_forever' } },
    { ids: ['1001'], patch: { status: 'ignored', statusDetails: { ignoreDuration: -5 } } },
    { ids: ['1001'], patch: { status: 'ignored', statusDetails: { ignoreUserCount: 5 } } },
    { ids: ['1001'], patch: { assignedTo: 'jane@example.com' } },
    // inconsistent combinations of status and details
    { ids: ['1001'], patch: { status: 'resolved', substatus: 'archived_forever' } },
    { ids: ['1001'], patch: { status: 'unresolved', substatus: 'archived_until_escalating' } },
    { ids: ['1001'], patch: { status: 'ignored', statusDetails: { inNextRelease: true } } },
    { ids: ['1001'], patch: { status: 'unresolved', statusDetails: { inNextRelease: true } } },
    { ids: ['1001'], patch: { status: 'resolved', statusDetails: { ignoreDuration: 60 } } },
    {
      ids: ['1001'],
      patch: { status: 'ignored', substatus: 'archived_forever', statusDetails: { ignoreDuration: 60 } },
    },
    { ids: ['1001'], patch: { isBookmarked: 'yes' } },
    { ids: Array.from({ length: 26 }, (_, i) => String(2000 + i)), patch: { hasSeen: true } },
  ];
  for (const input of bad) {
    await assert.rejects(call(REQUESTS.issuesUpdate, { connectionId: id, ...input }), (e) => {
      assert.equal(e.code, 'invalid_params', JSON.stringify(input));
      assert.equal(e.errorCode, 'invalid_params');
      assert.match(e.message, /^\[invalid_params\] /);
      return true;
    });
  }
  assert.equal(sentry.requests.length, 0, 'no network calls');
  assert.deepEqual(posts, []);
});

test('issues.update: ids: [] without connections is also invalid_params, not no_active_connection', async () => {
  const { call } = await setup();
  await assert.rejects(call(REQUESTS.issuesUpdate, { connectionId: 'nope', ids: [], patch: { hasSeen: true } }), {
    code: 'invalid_params',
  });
  assert.equal(sentry.requests.length, 0);
});

test('issues.update: 403 on PUT → [sentry_forbidden], no event and no re-read', async () => {
  const { call, id, posts } = await setup();
  sentry.route(`PUT ${ISSUES}`, () => ({
    status: 403,
    body: { detail: 'You do not have permission to perform this action.' },
  }));
  await assert.rejects(
    call(REQUESTS.issuesUpdate, { connectionId: id, ids: ['1001'], patch: { status: 'resolved' } }),
    (e) => {
      assert.equal(e.status, 403);
      assert.match(e.message, /^\[sentry_forbidden\] /);
      return true;
    },
  );
  assert.deepEqual(posts, []);
  assert.deepEqual(
    sentry.requests.map((r) => r.method),
    ['PUT'],
  );
});

test('issues.update: a re-read failure does not undo a successful PUT, the issue is absent from updated', async () => {
  const { call, id, posts } = await setup();
  sentry.route(`GET ${ISSUES}1002/`, () => ({ status: 500, body: { detail: 'boom' } }));
  const out = await call(REQUESTS.issuesUpdate, {
    connectionId: id,
    ids: ['1001', '1002'],
    patch: { status: 'resolved' },
  });
  assert.deepEqual(
    out.updated.map((it) => it.id),
    ['1001'],
  );
  assert.equal(store.issues.get('1002').status, 'resolved');
  assert.deepEqual(posts[0].payload, { ids: ['1001', '1002'], connectionId: id });
});

test('members.list / teams.list / users.me: contract fields; invitees without a user are excluded', async () => {
  const { call, id } = await setup();
  assert.deepEqual(await call(REQUESTS.membersList, { connectionId: id }), [
    { userId: '41', name: 'User 1', email: 'user1@example.com' },
    { userId: '42', name: 'User 2', email: 'user2@example.com' },
  ]);
  assert.deepEqual(await call(REQUESTS.teamsList, { connectionId: id }), [
    { id: '71', slug: 'team-1', name: 'Team 1' },
    { id: '72', slug: 'team-2', name: 'Team 2' },
  ]);
  assert.deepEqual(await call(REQUESTS.usersMe, { connectionId: id }), { id: '41', name: 'User 1' });
  for (const r of sentry.requests) {
    assert.equal(r.method, 'GET');
  }
  const members = sentry.requests.find((r) => r.path.endsWith('/members/'));
  assert.equal(members.query.get('per_page'), '100');
});

test('members.list: Link pagination', async () => {
  const { call, id } = await setup();
  const link = (cursor, results) =>
    `<${sentry.url}/x>; rel="previous"; results="false"; cursor="0:0:1", <${sentry.url}/x>; rel="next"; results="${results}"; cursor="${cursor}"`;
  sentry.route('GET /api/0/organizations/acme/members/', (req) =>
    req.query.get('cursor') === '0:100:0'
      ? { body: [memberFixture(2)], headers: { Link: link('0:200:0', false) } }
      : { body: [memberFixture(1)], headers: { Link: link('0:100:0', true) } },
  );
  const out = await call(REQUESTS.membersList, { connectionId: id });
  assert.deepEqual(
    out.map((m) => m.userId),
    ['41', '42'],
  );
  sentry.route('GET /api/0/organizations/acme/members/', () => ({ body: MEMBERS }));
});

test('users.me: 403 "requires a user" (integration token) → null without an error; other errors are errors', async () => {
  const conn = { id: 'c1', url: sentry.url, org: 'acme', token: '0'.repeat(64) };
  const a = createActions({ panels: { post() {} }, log() {} }, { resolveConnection: async () => conn });
  sentry.route('GET /api/0/users/me/', () => ({ status: 403, body: { detail: 'This action requires a user.' } }));
  assert.equal(await a.me(), null);

  const b = createActions({ panels: { post() {} }, log() {} }, { resolveConnection: async () => conn });
  sentry.route('GET /api/0/users/me/', () => ({
    status: 403,
    body: { detail: { code: 'user-required', message: 'This endpoint requires a user.', extra: {} } },
  }));
  assert.equal(await b.me(), null);

  const c = createActions({ panels: { post() {} }, log() {} }, { resolveConnection: async () => conn });
  sentry.route('GET /api/0/users/me/', () => ({ status: 401, body: { detail: 'Invalid token' } }));
  await assert.rejects(c.me(), /\[sentry_unauthorized\]/);
  sentry.route('GET /api/0/users/me/', () => ({ body: { id: '41', name: 'User 1' } }));
});

test('Assign lookups: 5 min cache per connection (and per its url/org)', async () => {
  let t = 1_000_000;
  let conn = { id: 'c1', url: sentry.url, org: 'acme', token: TOKEN };
  const a = createActions(
    { panels: { post() {} }, log() {} },
    { resolveConnection: async () => conn },
    { now: () => t },
  );
  const count = (suffix) => sentry.requests.filter((r) => r.path.endsWith(suffix)).length;
  for (const fn of [a.members, a.teams, a.me]) {
    await fn();
    await fn();
  }
  assert.deepEqual([count('/members/'), count('/teams/'), count('/users/me/')], [1, 1, 1]);
  t += ACTIONS_LOOKUP_TTL_MS - 1;
  await a.members();
  assert.equal(count('/members/'), 1, 'before expiry, from cache');
  t += 2;
  await a.members();
  assert.equal(count('/members/'), 2, 'after 5 min, fetched again');
  conn = { ...conn, org: 'other' };
  await assert.rejects(a.teams(), /\[sentry_not_found\]/);
});
