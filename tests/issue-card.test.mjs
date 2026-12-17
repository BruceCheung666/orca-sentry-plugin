import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import activate, { deactivate } from '../worker/main.mjs';
import { REQUESTS } from '../worker/protocol.mjs';
import { crumbParts } from '../panel/core/format.js';
import { MAX_STATS_POINTS, statsInterval } from '../worker/issues.mjs';
import { MAX_EVENT_BYTES } from '../worker/trim-event.mjs';
import { eventFixture, issueFixture, startFakeSentry, statsFixture, tagFixture } from './helpers/fake-sentry.mjs';

const TOKEN = 'sntryu_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const ISSUE = '/api/0/organizations/acme/issues/1001/';
const EVENTS = `${ISSUE}events/`;
const BIG_ID = 'c'.repeat(32);
const RICH_ID = 'e'.repeat(32);
const TAGS = `${ISSUE}tags/`;

let sentry;
before(async () => {
  sentry = await startFakeSentry();
  sentry.route(`GET ${ISSUE}`, () => ({
    body: issueFixture(1, {
      firstRelease: { version: 'web@1.0.0', shortVersion: '1.0.0', dateCreated: '2026-12-01T00:00:00Z' },
      lastRelease: null,
      activity: [{ type: 'note', data: { text: 'x'.repeat(1000) } }],
      tags: [
        { key: 'browser', name: 'Browser', totalValues: 12, topValues: [{ value: 'Chrome' }] },
        { key: 'environment', name: 'Environment', totalValues: '3' },
      ],
    }),
  }));
  sentry.route(`GET ${TAGS}`, () => ({
    body: [
      tagFixture(
        'browser',
        [
          ['Chrome', 6],
          ['Firefox', 2],
        ],
        { name: 'Browser', totalValues: 10 },
      ),
      tagFixture('user', [['id:7', 3, 'ann@example.com']], { name: 'User' }),
      tagFixture('empty', [], { totalValues: 99 }),
      tagFixture('url', [[`https://x/${'a'.repeat(500)}`, 1]]),
      tagFixture('environment', [['prod', 9]], { totalValues: 12 }),
    ],
  }));
  sentry.route('GET /api/0/organizations/acme/issues/1002/tags/', () => ({
    body: Array.from({ length: 30 }, (_, i) =>
      tagFixture(
        `tag${i}`,
        Array.from({ length: 25 }, (_, j) => [`v${j}`, 100 - j]),
        { totalValues: 1000 + i },
      ),
    ),
  }));
  sentry.route('GET /api/0/organizations/acme/events-stats/', (req) => {
    const q = req.query.get('query');
    if (q === 'issue.id:1002') {
      const n = MAX_STATS_POINTS + 50;
      return {
        body: statsFixture(
          Array.from({ length: n }, (_, i) => i),
          Array.from({ length: n }, () => 1),
        ),
      };
    }
    if (q === 'issue.id:1003') {
      return { status: 403, body: { detail: 'You do not have permission to perform this action.' } };
    }
    return { body: statsFixture([0, 5, 'x', 7.5], [0, 2, 1, 3]) };
  });
  sentry.route('GET /api/0/organizations/acme/events/', (req) =>
    req.query.get('query') === 'issue.id:1001'
      ? { body: { data: [{ 'count()': 12, 'count_unique(user)': 4 }] } }
      : { status: 500, body: { detail: 'boom' } },
  );
  sentry.route(`GET ${EVENTS}latest/`, () => ({ body: eventFixture() }));
  sentry.route(`GET ${EVENTS}${BIG_ID}/`, () => ({
    body: eventFixture({ id: BIG_ID, frames: 300, vars: 4096, crumbs: 1000, crumbData: 1200, line: 200 }),
  }));
  sentry.route(`GET ${EVENTS}${RICH_ID}/`, () => ({ body: eventFixture({ id: RICH_ID, richCrumbs: true }) }));
});
after(() => sentry.close());
afterEach(() => deactivate());

async function setup() {
  const handlers = {};
  const store = new Map();
  const secrets = new Map();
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
    log() {},
  });
  const call = async (name, input) => {
    const out = await handlers[name](input, {});
    const text = JSON.stringify(out);
    assert.deepEqual(JSON.parse(text), out, `${name}: ответ — plain JSON`);
    assert.ok(Buffer.byteLength(text) <= 960 * 1024, `${name}: ответ ≤ 960 KiB`);
    assert.ok(!text.includes(TOKEN), `${name}: токен в ответе`);
    return out;
  };
  const { id } = await call(REQUESTS.connectionsSave, { name: 'Prod', url: sentry.url, org: 'acme', token: TOKEN });
  return { call, id };
}

test('issues.get: только поля контракта, релизы и ключи тегов', async () => {
  const { call, id } = await setup();
  const it = await call(REQUESTS.issuesGet, { connectionId: id, id: '1001' });
  assert.deepEqual(Object.keys(it).sort(), [
    'assignedTo',
    'category',
    'count',
    'culprit',
    'firstRelease',
    'firstSeen',
    'hasSeen',
    'id',
    'isBookmarked',
    'lastRelease',
    'lastSeen',
    'permalink',
    'priority',
    'project',
    'shortId',
    'status',
    'substatus',
    'tags',
    'title',
    'userCount',
  ]);
  assert.equal(it.category, 'error');
  assert.equal(it.id, '1001');
  assert.equal(it.count, 15);
  assert.deepEqual(it.firstRelease, { version: 'web@1.0.0', shortVersion: '1.0.0' });
  assert.equal(it.lastRelease, null);
  assert.deepEqual(it.tags, [
    { key: 'browser', name: 'Browser', totalValues: 12 },
    { key: 'environment', name: 'Environment', totalValues: 3 },
  ]);
  assert.equal(sentry.requests.at(-1).path, ISSUE, 'org-scoped путь');
  assert.equal(sentry.requests.at(-1).headers.authorization, `Bearer ${TOKEN}`);
});

test('issues.event: latest по умолчанию, урезанное событие, prev/next', async () => {
  const { call, id } = await setup();
  const ev = await call(REQUESTS.issuesEvent, { connectionId: id, id: '1001' });
  const req = sentry.requests.at(-1);
  assert.equal(req.path, `${EVENTS}latest/`);
  assert.equal(req.query.has('collapse'), false, 'prev/next не отключаем');
  assert.equal(ev.previousEventID, 'b'.repeat(32));
  assert.equal(ev.nextEventID, null);
  assert.equal(ev.exception.values[0].frames.length, 6);
  assert.ok(ev.truncated && typeof ev.truncated === 'object');
  await call(REQUESTS.issuesEvent, { connectionId: id, id: '1001', eventId: 'latest' });
  assert.equal(sentry.requests.at(-1).path, `${EVENTS}latest/`);
});

test('issues.event: событие 3 MiB — ответ ≤ 900 KiB без __parts', async () => {
  const { call, id } = await setup();
  const ev = await call(REQUESTS.issuesEvent, { connectionId: id, id: '1001', eventId: BIG_ID });
  assert.equal(ev.__parts, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(ev)) <= MAX_EVENT_BYTES);
  assert.equal(ev.eventID, BIG_ID);
  assert.ok(ev.truncated.vars > 0);
  assert.deepEqual(ev.truncated.breadcrumbs, { total: 1000, kept: 100 });
});

test('issues.event: 404 события — SentryError с кодом sentry_not_found', async () => {
  const { call, id } = await setup();
  await assert.rejects(call(REQUESTS.issuesEvent, { connectionId: id, id: '1001', eventId: 'd'.repeat(32) }), (e) => {
    assert.equal(e.errorCode, 'sentry_not_found');
    assert.match(e.message, /^\[sentry_not_found\] /);
    assert.equal(e.status, 404);
    return true;
  });
  await assert.rejects(call(REQUESTS.issuesGet, { connectionId: id, id: '999' }), { errorCode: 'sentry_not_found' });
});

test('issues.get/event: id и eventId валидируются до запроса', async () => {
  const { call, id } = await setup();
  const before = sentry.requests.length;
  await assert.rejects(call(REQUESTS.issuesGet, { connectionId: id, id: '../projects' }), /Invalid issue id/);
  await assert.rejects(call(REQUESTS.issuesGet, { connectionId: id }), /Invalid issue id/);
  for (const dots of ['.', '..', '...']) {
    await assert.rejects(call(REQUESTS.issuesEvent, { connectionId: id, id: dots }), /Invalid issue id/);
  }
  await assert.rejects(
    call(REQUESTS.issuesEvent, { connectionId: id, id: '1001', eventId: 'newest' }),
    /Invalid event/,
  );
  await assert.rejects(call(REQUESTS.issuesEvent, { connectionId: id, id: '1001', eventId: '../../x' }), /Invalid/);
  assert.equal(sentry.requests.length, before, 'в Sentry ничего не ушло');
});

test('issues.event: JSON в message и console-crumb с data.arguments доходят до панели и разбираются', async () => {
  const { call, id } = await setup();
  const ev = await call(REQUESTS.issuesEvent, { connectionId: id, id: '1001', eventId: RICH_ID });
  const [apiErr, consoleCrumb] = ev.breadcrumbs.slice(-2).map(crumbParts);
  assert.deepEqual(apiErr.messageJson, { code: 3621, detail: 'quota exceeded', retry: [1, 2, 3] });
  assert.deepEqual(apiErr.data, { url: '/api/x', status: 429 });
  assert.equal(consoleCrumb.summary, '[{"user":7,"ok":true}]');
  assert.equal(consoleCrumb.messageJson, null);
});

test('issues.tags: форма ответа, org-scoped путь, теги без значений отброшены, порядок показа', async () => {
  const { call, id } = await setup();
  const r = await call(REQUESTS.issuesTags, { connectionId: id, issueId: '1001' });
  assert.equal(sentry.requests.at(-1).path, TAGS, 'org-scoped путь');
  assert.deepEqual(Object.keys(r), ['tags']);
  assert.deepEqual(
    r.tags.map((x) => x.key),
    ['environment', 'browser', 'url', 'user'],
  );
  assert.deepEqual(r.tags[1], {
    key: 'browser',
    name: 'Browser',
    totalValues: 10,
    top: [
      { value: 'Chrome', count: 6 },
      { value: 'Firefox', count: 2 },
    ],
  });
  assert.equal(r.tags[3].top[0].value, 'ann@example.com', 'для user — name, а не id:7');
  assert.equal(r.tags[2].top[0].value.length, 200, 'длинное значение урезано');
});

test('issues.tags: ≤ 20 тегов и ≤ 10 значений', async () => {
  const { call, id } = await setup();
  const r = await call(REQUESTS.issuesTags, { connectionId: id, issueId: '1002' });
  assert.equal(r.tags.length, 20);
  assert.ok(r.tags.every((x) => x.top.length === 10));
  assert.equal(r.tags[0].key, 'tag29', 'без приоритетных — по охвату');
  assert.deepEqual(
    r.tags[0].top.map((v) => v.count),
    [100, 99, 98, 97, 96, 95, 94, 93, 92, 91],
  );
});

test('issues.tags: пустой ответ, 404, issueId валидируется до запроса', async () => {
  const { call, id } = await setup();
  sentry.route('GET /api/0/organizations/acme/issues/1003/tags/', () => ({ body: [] }));
  assert.deepEqual(await call(REQUESTS.issuesTags, { connectionId: id, issueId: '1003' }), { tags: [] });
  await assert.rejects(call(REQUESTS.issuesTags, { connectionId: id, issueId: '999' }), {
    errorCode: 'sentry_not_found',
  });
  const before = sentry.requests.length;
  await assert.rejects(call(REQUESTS.issuesTags, { connectionId: id, issueId: '../x' }), /Invalid issue id/);
  await assert.rejects(call(REQUESTS.issuesTags, { connectionId: id }), /Invalid issue id/);
  assert.equal(sentry.requests.length, before, 'в Sentry ничего не ушло');
});

test('issues.tags: приоритетные теги переживают срез 20 и идут первыми, даже с малым охватом', async () => {
  const { call, id } = await setup();
  const wide = Array.from({ length: 23 }, (_, i) => tagFixture(`wide${i}`, [['v', 5000 + i]]));
  sentry.route('GET /api/0/organizations/acme/issues/1004/tags/', () => ({
    body: [
      ...wide,
      tagFixture('user', [['id:1', 2]], { totalValues: 2 }),
      tagFixture('url', [['/a', 3]], { totalValues: 3 }),
      tagFixture('os.name', [['mac', 4]], { totalValues: 4 }),
      tagFixture('release', [['1.0', 1]], { totalValues: 1 }),
      tagFixture('browser', [['Chrome', 6]], { totalValues: 6 }),
      tagFixture('environment', [['prod', 1]], { totalValues: 1 }),
    ],
  }));
  const r = await call(REQUESTS.issuesTags, { connectionId: id, issueId: '1004' });
  assert.equal(r.tags.length, 20);
  assert.deepEqual(
    r.tags.slice(0, 6).map((x) => x.key),
    ['environment', 'release', 'browser', 'os.name', 'url', 'user'],
  );
  assert.equal(r.tags[6].key, 'wide22', 'остальные — по убыванию охвата');
});

test('issues.tags: худший случай (30 тегов × 25 значений по 500 символов) — ответ < 64 KiB', async () => {
  const { call, id } = await setup();
  const long = (c) => c.repeat(500);
  sentry.route('GET /api/0/organizations/acme/issues/1005/tags/', () => ({
    body: Array.from({ length: 30 }, (_, i) =>
      tagFixture(
        long('k'),
        Array.from({ length: 25 }, (_, j) => [long(String(j % 10)) + j, 100 - j]),
        {
          name: long('n') + i,
          totalValues: 1000 + i,
        },
      ),
    ),
  }));
  const r = await call(REQUESTS.issuesTags, { connectionId: id, issueId: '1005' });
  assert.equal(r.tags.length, 20);
  assert.ok(r.tags.every((x) => x.key.length === 200 && x.name.length === 200));
  assert.ok(r.tags.every((x) => x.top.length === 10 && x.top.every((v) => v.value.length <= 200)));
  assert.ok(Buffer.byteLength(JSON.stringify(r)) < 64 * 1024);
});

test('issues.tags: обрезка не рвёт суррогатную пару на границе 200 символов', async () => {
  const { call, id } = await setup();
  sentry.route('GET /api/0/organizations/acme/issues/1006/tags/', () => ({
    body: [
      tagFixture('url', [
        [`${'a'.repeat(199)}😀`, 3],
        [`${'b'.repeat(198)}😀`, 2],
      ]),
    ],
  }));
  const r = await call(REQUESTS.issuesTags, { connectionId: id, issueId: '1006' });
  const [cut, whole] = r.tags[0].top.map((v) => v.value);
  assert.equal(cut, 'a'.repeat(199), 'старший суррогат на границе отброшен');
  assert.equal(whole, `${'b'.repeat(198)}😀`, 'целая пара помещается');
  assert.doesNotMatch(JSON.stringify(r), /\\ud83d"/i, 'в JSON нет оборванного суррогата');
});

test('statsInterval: интервал по периоду, пустое — 24h, мусор и > 90d отклоняются', () => {
  const pairs = { '1h': '5m', '24h': '1h', '7d': '6h', '14d': '12h', '30d': '1d', '90d': '1d', '2w': '12h' };
  for (const [period, interval] of Object.entries(pairs)) {
    assert.deepEqual(statsInterval(period), { period, interval }, period);
  }
  assert.deepEqual(statsInterval(undefined), { period: '24h', interval: '1h' });
  for (const bad of ['x', '0h', '91d', '9999w', '1h; drop', '../1d']) {
    assert.throws(() => statsInterval(bad), /Invalid period/, bad);
  }
});

test('issues.stats: org-scoped events-stats, оба ряда, итоги из events/, форма ответа', async () => {
  const { call, id } = await setup();
  const r = await call(REQUESTS.issuesStats, { connectionId: id, issueId: '1001', statsPeriod: '7d' });
  const stats = sentry.requests.find((x) => x.path === '/api/0/organizations/acme/events-stats/');
  assert.equal(stats.query.get('query'), 'issue.id:1001');
  assert.equal(stats.query.get('statsPeriod'), '7d');
  assert.equal(stats.query.get('interval'), '6h');
  assert.equal(stats.query.get('project'), '-1');
  assert.equal(stats.query.get('dataset'), 'errors');
  assert.equal(stats.query.get('partial'), '1');
  assert.deepEqual(stats.query.getAll('yAxis'), ['count()', 'count_unique(user)']);
  assert.deepEqual(Object.keys(r).sort(), ['events', 'interval', 'period', 'totals', 'users']);
  assert.equal(r.period, '7d');
  assert.equal(r.interval, '6h');
  assert.deepEqual(
    r.events.map((p) => p[1]),
    [0, 5, 0, 7.5],
    'нечисловое — 0',
  );
  assert.deepEqual(
    r.users.map((p) => p[1]),
    [0, 2, 1, 3],
  );
  assert.deepEqual(r.totals, { events: 12, users: 4 });
});

test('issues.stats: ≤ 200 точек (хвост ряда), без итогов — сумма точек и users: null', async () => {
  const { call, id } = await setup();
  const r = await call(REQUESTS.issuesStats, { connectionId: id, issueId: '1002' });
  assert.equal(r.period, '24h');
  assert.equal(r.events.length, MAX_STATS_POINTS);
  assert.equal(r.users.length, MAX_STATS_POINTS);
  assert.equal(r.events.at(-1)[1], MAX_STATS_POINTS + 49, 'остаётся свежий конец ряда');
  assert.equal(r.totals.users, null, 'events/ ответил 500 — итог пользователей неизвестен');
  assert.equal(
    r.totals.events,
    r.events.reduce((n, p) => n + p[1], 0),
  );
});

test('issues.stats: короткий id идёт как issue:<id>; ошибки Sentry → коды, id и период валидируются до запроса', async () => {
  const { call, id } = await setup();
  await call(REQUESTS.issuesStats, { connectionId: id, issueId: 'WEB-1A' });
  const last = sentry.requests.findLast((x) => x.path === '/api/0/organizations/acme/events-stats/');
  assert.equal(last.query.get('query'), 'issue:WEB-1A');
  await assert.rejects(call(REQUESTS.issuesStats, { connectionId: id, issueId: '1003' }), {
    errorCode: 'sentry_forbidden',
  });
  const before = sentry.requests.length;
  await assert.rejects(call(REQUESTS.issuesStats, { connectionId: id, issueId: '../x' }), /Invalid issue id/);
  await assert.rejects(call(REQUESTS.issuesStats, { connectionId: id }), /Invalid issue id/);
  await assert.rejects(
    call(REQUESTS.issuesStats, { connectionId: id, issueId: '1001', statsPeriod: '1y' }),
    /Invalid period/,
  );
  assert.equal(sentry.requests.length, before, 'в Sentry ничего не ушло');
});
