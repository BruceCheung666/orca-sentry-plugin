import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import activate, { deactivate } from '../worker/main.mjs';
import { REQUESTS } from '../worker/protocol.mjs';
import { SKIP_TTL_MS, SKIPS_PREFIX, createSkips } from '../worker/skips.mjs';
import { issueFixture, issueStore, startFakeSentry } from './helpers/fake-sentry.mjs';

const TOKEN = 'sntryu_ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';
const HOUR = 3_600_000;

const memoryStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: async (k) => (data.has(k) ? structuredClone(data.get(k)) : null),
    set: async (k, v) => data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
  };
};
const make = (storage, clock) => createSkips({ storage }, { now: () => clock.t });

test('skips.add: the record is for 24 h under the connection key; skips.list returns it', async () => {
  const storage = memoryStorage();
  const clock = { t: 1_000_000 };
  const skips = make(storage, clock);
  const out = await skips.add({ connectionId: 'c1', id: '1001' });
  assert.deepEqual(out, { items: [{ id: '1001', until: 1_000_000 + SKIP_TTL_MS }] });
  assert.equal(SKIP_TTL_MS, 24 * HOUR);
  assert.deepEqual(storage.data.get(`${SKIPS_PREFIX}c1`), { 1001: 1_000_000 + SKIP_TTL_MS });
  assert.deepEqual(await skips.list({ connectionId: 'c1' }), out);
  assert.deepEqual(await skips.list({ connectionId: 'c2' }), { items: [] }, 'another connection has its own record');
});

test('skips: an expired record is not returned and is cleaned from storage; the fresh ones stay', async () => {
  const storage = memoryStorage();
  const clock = { t: 0 };
  const skips = make(storage, clock);
  await skips.add({ connectionId: 'c1', id: '1' });
  clock.t = 10 * HOUR;
  await skips.add({ connectionId: 'c1', id: '2' });
  clock.t = 23 * HOUR;
  assert.deepEqual(
    (await skips.list({ connectionId: 'c1' })).items.map((i) => i.id).sort(),
    ['1', '2'],
    'the first is still active a minute before 24 h',
  );
  clock.t = 24 * HOUR;
  assert.deepEqual(
    (await skips.list({ connectionId: 'c1' })).items.map((i) => i.id),
    ['2'],
    'the first one expired',
  );
  assert.deepEqual(Object.keys(storage.data.get(`${SKIPS_PREFIX}c1`)), ['2'], 'and is removed from storage');
  clock.t = 40 * HOUR;
  assert.deepEqual(await skips.list({ connectionId: 'c1' }), { items: [] });
  assert.equal(storage.data.has(`${SKIPS_PREFIX}c1`), false, 'an empty record is deleted');
});

test('skips.add: a repeated skip extends the term; an expired record of another issue is cleaned on the write', async () => {
  const storage = memoryStorage();
  const clock = { t: 0 };
  const skips = make(storage, clock);
  await skips.add({ connectionId: 'c1', id: '1' });
  await skips.add({ connectionId: 'c1', id: '2' });
  clock.t = 12 * HOUR;
  const out = await skips.add({ connectionId: 'c1', id: '2' });
  assert.deepEqual(out.items.find((i) => i.id === '2').until, 36 * HOUR);
  clock.t = 25 * HOUR;
  const next = await skips.add({ connectionId: 'c1', id: '3' });
  assert.deepEqual(next.items.map((i) => i.id).sort(), ['2', '3'], 'issue 1 expired');
});

test('skips: junk in storage is ignored; input is checked (numeric issue id, non-empty connectionId)', async () => {
  const storage = memoryStorage({ [`${SKIPS_PREFIX}c1`]: { 7: 5 * HOUR, abc: 5 * HOUR, 8: 'soon', 9: null } });
  const clock = { t: 0 };
  const skips = make(storage, clock);
  assert.deepEqual(await skips.list({ connectionId: 'c1' }), { items: [{ id: '7', until: 5 * HOUR }] });
  for (const input of [
    { connectionId: 'c1' },
    { connectionId: 'c1', id: 'WEB-1' },
    { connectionId: '', id: '1' },
    {},
  ]) {
    await assert.rejects(skips.add(input), (e) => e.code === 'invalid_params', JSON.stringify(input));
  }
  await assert.rejects(skips.list({}), (e) => e.code === 'invalid_params');
});

let sentry;
before(async () => {
  sentry = await startFakeSentry();
});
after(async () => {
  await sentry.close();
});
afterEach(() => deactivate());

test('skips.add / skips.list through the worker handlers: nothing is sent to Sentry, the response is plain JSON, the token is not in it', async () => {
  issueStore(sentry, { issues: [issueFixture(1)] });
  const handlers = {};
  const storage = memoryStorage();
  const secrets = new Map();
  activate({
    panels: { handle: (name, fn) => (handlers[name] = fn), post() {} },
    commands: { register() {} },
    events: { on() {} },
    host: { has: () => true, call: async (m) => (m === 'secrets.protection' ? { status: 'os-keyring' } : {}) },
    storage,
    secrets: {
      get: async (k) => secrets.get(k) ?? null,
      set: async (k, v) => secrets.set(k, v),
      delete: async (k) => secrets.delete(k),
    },
    log() {},
  });
  const { id } = await handlers[REQUESTS.connectionsSave](
    { name: 'Prod', url: sentry.url, org: 'acme', token: TOKEN },
    {},
  );
  sentry.requests.length = 0;
  const added = await handlers[REQUESTS.skipsAdd]({ connectionId: id, id: '1001' }, {});
  const listed = await handlers[REQUESTS.skipsList]({ connectionId: id }, {});
  assert.deepEqual(listed, added);
  assert.equal(listed.items[0].id, '1001');
  assert.equal(JSON.stringify(listed).includes(TOKEN), false);
  assert.deepEqual(JSON.parse(JSON.stringify(listed)), listed);
  assert.equal(sentry.requests.length, 0, 'Skip writes nothing to Sentry (and reads nothing)');
});

test('skips.remove: drops the record of one issue, the others and their terms are untouched; the last one deletes the key', async () => {
  const storage = memoryStorage();
  const clock = { t: 0 };
  const skips = make(storage, clock);
  await skips.add({ connectionId: 'c1', id: '1' });
  clock.t = HOUR;
  await skips.add({ connectionId: 'c1', id: '2' });
  assert.deepEqual(await skips.remove({ connectionId: 'c1', id: '1' }), {
    items: [{ id: '2', until: HOUR + SKIP_TTL_MS }],
  });
  assert.deepEqual(await skips.list({ connectionId: 'c1' }), { items: [{ id: '2', until: HOUR + SKIP_TTL_MS }] });
  assert.deepEqual(await skips.remove({ connectionId: 'c1', id: '5' }), {
    items: [{ id: '2', until: HOUR + SKIP_TTL_MS }],
  });
  await skips.remove({ connectionId: 'c1', id: '2' });
  assert.equal(storage.data.has(`${SKIPS_PREFIX}c1`), false);
  await assert.rejects(skips.remove({ connectionId: 'c1', id: 'x' }), (e) => e.code === 'invalid_params');
});

test('skips.remove: a removed issue can be skipped again for a full 24 h', async () => {
  const clock = { t: 0 };
  const skips = make(memoryStorage(), clock);
  await skips.add({ connectionId: 'c1', id: '1' });
  clock.t = 5 * HOUR;
  await skips.remove({ connectionId: 'c1', id: '1' });
  assert.deepEqual(await skips.add({ connectionId: 'c1', id: '1' }), { items: [{ id: '1', until: 29 * HOUR }] });
});
