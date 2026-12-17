import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import activate, { deactivate } from '../worker/main.mjs';
import { REQUESTS } from '../worker/protocol.mjs';
import { crumbParts } from '../panel/core/format.js';
import { MAX_EVENT_BYTES } from '../worker/trim-event.mjs';
import { eventFixture, issueFixture, startFakeSentry } from './helpers/fake-sentry.mjs';

const TOKEN = 'sntryu_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const ISSUE = '/api/0/organizations/acme/issues/1001/';
const EVENTS = `${ISSUE}events/`;
const BIG_ID = 'c'.repeat(32);
const RICH_ID = 'e'.repeat(32);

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
