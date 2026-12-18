import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { createIssues, ISSUES_LIMIT, LOOKUP_TTL_MS } from '../worker/issues.mjs';
import activate, { deactivate } from '../worker/main.mjs';
import { REQUESTS } from '../worker/protocol.mjs';
import { issueFixture, startFakeSentry } from './helpers/fake-sentry.mjs';

const TOKEN = 'sntryu_dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';
const ISSUES = 'GET /api/0/organizations/acme/issues/';
const PAGE2 = `0:${ISSUES_LIMIT}:0`;

let sentry;
before(async () => {
  sentry = await startFakeSentry();
  // Two pages: the first with next results="true", the second with results="false" (Sentry always returns a cursor).
  sentry.route(ISSUES, (r) => {
    const second = r.query.get('cursor') === PAGE2;
    const link = (results, cursor) =>
      `<${sentry.url}/api/0/organizations/acme/issues/?cursor=${cursor}>; rel="next"; results="${results}"; cursor="${cursor}"`;
    const items = second
      ? [issueFixture(ISSUES_LIMIT + 1, { permalink: undefined, stats: {}, assignedTo: null, count: 'x' })]
      : Array.from({ length: ISSUES_LIMIT }, (_, i) => issueFixture(i + 1));
    return {
      body: items,
      headers: {
        Link: [
          `<${sentry.url}/api/0/organizations/acme/issues/?cursor=0:0:1>; rel="previous"; results="false"; cursor="0:0:1"`,
          second ? link(false, '0:100:0') : link(true, PAGE2),
        ].join(', '),
      },
    };
  });
  sentry.route('GET /api/0/organizations/acme/projects/', (r) =>
    r.query.get('cursor') === 'p2'
      ? { body: [{ id: '8', slug: 'api', name: 'API', platform: null, team: { id: 1 } }] }
      : {
          body: [{ id: '7', slug: 'web', name: 'Web', platform: 'javascript', features: ['x'] }],
          headers: { Link: `<${sentry.url}/x>; rel="next"; results="true"; cursor="p2"` },
        },
  );
  sentry.route('GET /api/0/organizations/acme/environments/', () => ({
    body: [
      { id: '1', name: 'production', isHidden: false },
      { id: '2', name: 'staging', isHidden: false },
    ],
  }));
  sentry.route('GET /api/0/organizations/denied/issues/', () => ({
    status: 403,
    body: { detail: 'You do not have permission to perform this action.' },
  }));
});
after(() => sentry.close());
afterEach(() => deactivate());

// Minimal fake orca: in-memory storage/secrets, handlers go into a table.
async function setup(org = 'acme') {
  const handlers = {};
  const store = new Map();
  const secrets = new Map();
  const logs = [];
  activate({
    panels: {
      handle: (name, fn) => {
        handlers[name] = fn;
      },
      post() {},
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
    log: (m) => logs.push(m),
  });
  const call = async (name, input) => {
    const out = await handlers[name](input, {});
    const text = JSON.stringify(out);
    assert.deepEqual(JSON.parse(text), out, `${name}: response is plain JSON`);
    assert.ok(Buffer.byteLength(text) <= 960 * 1024, `${name}: response ≤ 960 KiB`);
    assert.ok(!text.includes(TOKEN), `${name}: token in the response`);
    return out;
  };
  const { id } = await call(REQUESTS.connectionsSave, { name: 'Prod', url: sentry.url, org, token: TOKEN });
  return { call, id, logs };
}

const lastQuery = (key = ISSUES) => {
  const r = sentry.requests.filter((x) => `${x.method} ${x.path}` === key).at(-1);
  return r.query;
};

test('issues.list: the Sentry request waits 30 s; the lookups keep the 15 s default', async () => {
  const { call } = await setup();
  const realTimeout = AbortSignal.timeout;
  const waits = [];
  AbortSignal.timeout = (ms) => {
    waits.push(ms);
    return realTimeout.call(AbortSignal, ms);
  };
  try {
    await call(REQUESTS.issuesList, {});
    assert.deepEqual(waits, [30_000]);
    waits.length = 0;
    await call(REQUESTS.projectsList, {});
    assert.deepEqual(waits, [15_000, 15_000], 'projects: two pages at the default timeout');
  } finally {
    AbortSignal.timeout = realTimeout;
  }
});

test('issues.list: two pages via Link, next.cursor on the first, null on the second', async () => {
  const { call } = await setup();
  const first = await call(REQUESTS.issuesList, {});
  assert.equal(first.items.length, ISSUES_LIMIT);
  assert.deepEqual(first.next, { cursor: PAGE2 });
  const q = lastQuery();
  assert.equal(q.get('query'), 'is:unresolved', 'default query');
  assert.equal(ISSUES_LIMIT, 25, 'the page size of the official UI');
  assert.equal(q.get('limit'), '25');
  assert.equal(q.get('statsPeriod'), '24h');
  assert.equal(q.get('sort'), 'date');
  assert.equal(q.has('project'), false, 'an empty project is not passed');
  assert.equal(q.has('environment'), false);
  assert.equal(q.has('cursor'), false);
  assert.equal(sentry.requests.at(-1).headers.authorization, `Bearer ${TOKEN}`);

  const second = await call(REQUESTS.issuesList, { cursor: first.next.cursor });
  assert.equal(lastQuery().get('cursor'), PAGE2);
  assert.equal(second.items.length, 1);
  assert.equal(second.next, null);
});

test('issues.list: an item has contract fields only, count as a number, stats as an array', async () => {
  const { call } = await setup();
  const { items } = await call(REQUESTS.issuesList, {});
  const it = items[2];
  assert.deepEqual(Object.keys(it).sort(), [
    'assignedTo',
    'count',
    'culprit',
    'firstSeen',
    'hasSeen',
    'id',
    'isBookmarked',
    'lastSeen',
    'level',
    'permalink',
    'priority',
    'project',
    'shortId',
    'stats',
    'status',
    'substatus',
    'title',
    'userCount',
  ]);
  assert.equal(it.count, 35);
  assert.equal(typeof it.count, 'number');
  assert.equal(it.userCount, 3);
  assert.deepEqual(it.project, { id: '7', slug: 'web' });
  assert.deepEqual(it.assignedTo, { type: 'user', id: '42', name: 'Jane' });
  assert.equal(it.permalink, 'https://sentry.example/organizations/acme/issues/1003/');
  assert.equal(it.stats.length, 24);
  assert.deepEqual(it.stats[1], [1_765_900_000 + 3600, 1]);

  // Second page: no permalink/stats, assignedTo null, count is not a number.
  const { items: page2 } = await call(REQUESTS.issuesList, { cursor: PAGE2 });
  assert.equal(page2[0].permalink, `${sentry.url}/organizations/acme/issues/${1000 + ISSUES_LIMIT + 1}/`);
  assert.deepEqual(page2[0].stats, []);
  assert.equal(page2[0].assignedTo, null);
  assert.equal(page2[0].count, 0);
});

test('issues.list: filters as arrays via repeated parameters, an empty query as is', async () => {
  const { call } = await setup();
  await call(REQUESTS.issuesList, {
    query: '',
    project: ['7', '8'],
    environment: ['production', 'staging'],
    statsPeriod: '14d',
    sort: 'freq',
  });
  const q = lastQuery();
  assert.equal(q.get('query'), '');
  assert.deepEqual(q.getAll('project'), ['7', '8']);
  assert.deepEqual(q.getAll('environment'), ['production', 'staging']);
  assert.equal(q.get('statsPeriod'), '14d');
  assert.equal(q.get('sort'), 'freq');

  await assert.rejects(call(REQUESTS.issuesList, { sort: 'trends; drop' }), /Unknown sort/);
  await assert.rejects(call(REQUESTS.issuesList, { statsPeriod: 'forever' }), /Invalid period/);
});

test('issues.list: Sentry 403 is a SentryError with a status, without the token', async () => {
  const { call } = await setup('denied');
  await assert.rejects(call(REQUESTS.issuesList, {}), (e) => {
    assert.equal(e.name, 'SentryError');
    assert.equal(e.status, 403);
    assert.match(e.message, /^\[sentry_forbidden\] Access denied \(403\)/);
    assert.equal(e.errorCode, 'sentry_forbidden');
    assert.ok(!e.message.includes(TOKEN));
    return true;
  });
});

test('issues.list: no connection gives a clear error', async () => {
  const { call, id } = await setup();
  await call(REQUESTS.connectionsDelete, { id });
  await assert.rejects(call(REQUESTS.issuesList, {}), { errorCode: 'no_active_connection' });
});

test('projects.list and environments.list: org-scoped paths, project pagination, contract fields only', async () => {
  const { call } = await setup();
  const before = sentry.requests.length;
  assert.deepEqual(await call(REQUESTS.projectsList, {}), [
    { id: '7', slug: 'web', name: 'Web', platform: 'javascript' },
    { id: '8', slug: 'api', name: 'API', platform: null },
  ]);
  assert.deepEqual(await call(REQUESTS.environmentsList, {}), [
    { id: '1', name: 'production' },
    { id: '2', name: 'staging' },
  ]);
  const paths = sentry.requests.slice(before).map((r) => r.path);
  assert.deepEqual(paths, [
    '/api/0/organizations/acme/projects/',
    '/api/0/organizations/acme/projects/',
    '/api/0/organizations/acme/environments/',
  ]);
  assert.equal(lastQuery('GET /api/0/organizations/acme/environments/').get('visibility'), 'visible');
});

test('lookups: 60 s cache per connection', async () => {
  let t = 1_000_000;
  const conn = { id: 'c1', url: sentry.url, org: 'acme', token: TOKEN };
  const other = { ...conn, id: 'c2' };
  const s = createIssues(
    { resolveConnection: async (i) => (i.connectionId === 'c2' ? other : conn) },
    { now: () => t },
  );
  const count = () => sentry.requests.filter((r) => r.path.endsWith('/environments/')).length;
  const base = count();
  await s.environments({});
  await s.environments({});
  assert.equal(count(), base + 1, 'a repeat within the TTL is served from cache');
  await s.environments({ connectionId: 'c2' });
  assert.equal(count(), base + 2, 'another connection has its own cache');
  t += LOOKUP_TTL_MS;
  await s.environments({});
  assert.equal(count(), base + 3, 'after the TTL expires, a new request');
});

test('issues.list: `ids` goes as repeated `group` on the same endpoint; bad ids are refused before any request', async () => {
  const { call } = await setup();
  await call(REQUESTS.issuesList, { query: '', ids: ['1001', 1002] });
  const q = lastQuery();
  assert.deepEqual(q.getAll('group'), ['1001', '1002']);
  assert.equal(q.get('query'), '');
  await call(REQUESTS.issuesList, {});
  assert.equal(lastQuery().has('group'), false, 'no ids — no group');
  const before = sentry.requests.length;
  for (const ids of [['abc'], ['1/../2'], Array.from({ length: 101 }, (_, i) => String(i + 1))]) {
    await assert.rejects(
      call(REQUESTS.issuesList, { ids }),
      (e) => e.code === 'invalid_params' || e.errorCode === 'invalid_params',
    );
  }
  assert.equal(sentry.requests.length, before);
});
