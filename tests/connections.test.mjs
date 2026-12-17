import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { ORG_TOKEN_WARNING, STORAGE_KEY, normalizeUrl } from '../worker/connections.mjs';
import activate, { deactivate } from '../worker/main.mjs';
import { EVENTS, REQUESTS } from '../worker/protocol.mjs';
import { startFakeSentry } from './helpers/fake-sentry.mjs';

const TOKEN = 'sntryu_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN2 = 'sntryu_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ORG_TOKEN = 'sntrys_eyJpYXQiOjE3MDAwMDAwMDB9_cccccccccccccccc';
const SECRETS = [TOKEN, TOKEN2, ORG_TOKEN];

let sentry;
before(async () => {
  sentry = await startFakeSentry();
  sentry.route('GET /api/0/', (r) => {
    const auth = r.headers.authorization;
    if (auth === `Bearer ${TOKEN}` || auth === `Bearer ${TOKEN2}`) {
      return {
        body: {
          version: '0',
          auth: { scopes: auth.endsWith(TOKEN2) ? ['org:read'] : ['event:read', 'event:write', 'org:read'] },
          user: { id: '42', name: 'Jane', username: 'jane' },
        },
      };
    }
    if (auth === `Bearer ${ORG_TOKEN}`) {
      return { body: { version: '0', auth: { scopes: ['org:ci'] }, user: null } };
    }
    return { status: 401, body: { detail: 'Invalid token' } };
  });
  sentry.route('GET /api/0/organizations/acme/', (r) =>
    r.headers.authorization === `Bearer ${ORG_TOKEN}`
      ? { status: 403, body: { detail: 'You do not have permission to perform this action.' } }
      : { body: { id: '1', slug: 'acme', name: 'Acme Inc' } },
  );
});
after(() => sentry.close());
afterEach(() => deactivate());

// Фейк orca с журналом всего, что уходит в storage/логи/панель, — токен нигде, кроме secrets.
function fakeOrca({ protection = 'os-keyring' } = {}) {
  const handlers = {};
  const store = new Map();
  const secrets = new Map();
  const journal = { storage: [], posts: [], logs: [] };
  const orca = {
    panels: {
      handle: (name, fn) => {
        handlers[name] = fn;
      },
      post: (event, payload) => journal.posts.push({ event, payload }),
    },
    commands: { register() {} },
    events: { on() {} },
    host: {
      has: () => true,
      call: async (method) => (method === 'secrets.protection' ? { status: protection } : { ok: true }),
    },
    storage: {
      get: async (k) => (store.has(k) ? structuredClone(store.get(k)) : null),
      set: async (k, v) => {
        journal.storage.push(JSON.stringify(v));
        store.set(k, structuredClone(v));
      },
      delete: async (k) => store.delete(k),
    },
    secrets: {
      get: async (k) => secrets.get(k) ?? null,
      set: async (k, v) => {
        if (protection === 'unavailable') {
          throw new Error('secrets unavailable');
        }
        secrets.set(k, v);
      },
      delete: async (k) => secrets.delete(k),
    },
    log: (m) => journal.logs.push(m),
  };
  activate(orca);
  const call = async (name, input) => {
    const out = await handlers[name](input, {});
    // Инварианты ответа: plain JSON, без токена.
    assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
    for (const s of SECRETS) {
      assert.ok(!JSON.stringify(out).includes(s), `${name}: токен в ответе`);
    }
    return out;
  };
  const leaks = () => {
    const all = [...journal.storage, ...journal.logs, JSON.stringify(journal.posts)].join('\n');
    return SECRETS.filter((s) => all.includes(s));
  };
  return { call, store, secrets, journal, leaks };
}

const noLeak = async (p) =>
  assert.rejects(p, (e) => {
    for (const s of SECRETS) {
      assert.ok(!String(e.message).includes(s) && !JSON.stringify(e.detail ?? '').includes(s), 'токен в ошибке');
    }
    return true;
  });

test('connections.list на чистом storage', async () => {
  const f = fakeOrca();
  assert.deepEqual(await f.call(REQUESTS.connectionsList), { connections: [], activeId: null });
});

test('connections.save/list/setActive/delete: метаданные в storage, токен только в secrets', async () => {
  const f = fakeOrca();
  const a = await f.call(REQUESTS.connectionsSave, {
    name: ' Prod ',
    url: ` ${sentry.url}/ `,
    org: 'acme',
    token: TOKEN,
  });
  assert.equal(a.activeId, a.id, 'первое подключение становится активным');
  assert.deepEqual(a.connections, [{ id: a.id, name: 'Prod', url: sentry.url, org: 'acme', hasToken: true }]);
  assert.match(a.id, /^[0-9a-f-]{36}$/);
  assert.equal(f.secrets.get(`token:${a.id}`), TOKEN);
  assert.deepEqual(f.store.get(STORAGE_KEY), {
    connections: [{ id: a.id, name: 'Prod', url: sentry.url, org: 'acme' }],
    activeId: a.id,
  });

  const b = await f.call(REQUESTS.connectionsSave, { url: 'https://de.sentry.io', org: 'beta', token: TOKEN2 });
  assert.equal(b.activeId, a.id, 'новое подключение не перехватывает активное');
  assert.equal(b.connections[1].name, 'beta · de.sentry.io');

  // Правка без токена: токен прежний, метаданные новые; затем смена токена.
  await f.call(REQUESTS.connectionsSave, { id: b.id, name: 'EU', url: 'https://de.sentry.io', org: 'beta' });
  assert.equal(f.secrets.get(`token:${b.id}`), TOKEN2);
  await f.call(REQUESTS.connectionsSave, {
    id: b.id,
    name: 'EU',
    url: 'https://de.sentry.io',
    org: 'beta',
    token: TOKEN,
  });
  assert.equal(f.secrets.get(`token:${b.id}`), TOKEN);

  assert.equal((await f.call(REQUESTS.connectionsSetActive, { id: b.id })).activeId, b.id);
  const left = await f.call(REQUESTS.connectionsDelete, { id: b.id });
  assert.equal(left.activeId, a.id, 'удаление активного переключает на оставшееся');
  assert.equal(f.secrets.has(`token:${b.id}`), false);
  assert.deepEqual(
    left.connections.map((c) => c.id),
    [a.id],
  );
  const none = await f.call(REQUESTS.connectionsDelete, { id: a.id });
  assert.deepEqual(none, { connections: [], activeId: null });

  assert.equal(f.journal.posts.length, 7, 'после каждого изменения — событие');
  assert.ok(f.journal.posts.every((p) => p.event === EVENTS.connectionsChanged && p.payload === undefined));
  assert.deepEqual(f.leaks(), []);
});

test('connections.save: валидация URL/org/токена, неизвестный id', async () => {
  const f = fakeOrca();
  await noLeak(f.call(REQUESTS.connectionsSave, { url: 'sentry.io', org: 'acme', token: TOKEN }));
  await noLeak(f.call(REQUESTS.connectionsSave, { url: 'https://u:p@sentry.io', org: 'acme', token: TOKEN }));
  await noLeak(f.call(REQUESTS.connectionsSave, { url: 'https://sentry.io', org: 'a/b', token: TOKEN }));
  await assert.rejects(f.call(REQUESTS.connectionsSave, { url: 'https://sentry.io', org: 'acme' }), /токен/);
  await assert.rejects(f.call(REQUESTS.connectionsSetActive, { id: 'nope' }), /не найдено/);
  assert.equal(f.journal.storage.length, 0);
  assert.equal(normalizeUrl(' https://h.example/sentry/api/0/ '), 'https://h.example/sentry');
});

test('connections.save: хранилище секретов недоступно → ошибка, метаданные не сохранены', async () => {
  const f = fakeOrca({ protection: 'unavailable' });
  await assert.rejects(
    f.call(REQUESTS.connectionsSave, { url: 'https://sentry.io', org: 'acme', token: TOKEN }),
    /хранилище секретов недоступно/i,
  );
  assert.equal(f.journal.storage.length, 0);
  assert.deepEqual(await f.call(REQUESTS.connectionsList), { connections: [], activeId: null });
});

test('connections.test: до сохранения по url/org/token и по id из secrets', async () => {
  const f = fakeOrca();
  const ok = await f.call(REQUESTS.connectionsTest, { url: sentry.url, org: 'acme', token: TOKEN });
  assert.deepEqual(ok, {
    ok: true,
    user: { id: '42', name: 'Jane' },
    scopes: ['event:read', 'event:write', 'org:read'],
    org: { slug: 'acme', name: 'Acme Inc' },
    warnings: [],
  });

  const { id } = await f.call(REQUESTS.connectionsSave, { url: sentry.url, org: 'acme', token: TOKEN2 });
  const weak = await f.call(REQUESTS.connectionsTest, { id });
  assert.deepEqual(weak.warnings, ['missing scope event:read', 'missing scope event:write']);
  // Переданный токен приоритетнее сохранённого.
  assert.deepEqual((await f.call(REQUESTS.connectionsTest, { id, token: TOKEN })).warnings, []);
  assert.equal(sentry.requests.at(-1).headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(sentry.requests.at(-1).query.get('detailed'), '0');
  assert.deepEqual(f.leaks(), []);
});

test('connections.test: 401 → SentryError status 401 без токена', async () => {
  const f = fakeOrca();
  const bad = 'sntryu_dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';
  await assert.rejects(f.call(REQUESTS.connectionsTest, { url: sentry.url, org: 'acme', token: bad }), (e) => {
    assert.equal(e.status, 401);
    assert.ok(!e.message.includes(bad));
    return true;
  });
});

test('connections.test: org-токен sntrys_ — save принимает, test предупреждает', async () => {
  const f = fakeOrca();
  const { id } = await f.call(REQUESTS.connectionsSave, { url: sentry.url, org: 'acme', token: ORG_TOKEN });
  const r = await f.call(REQUESTS.connectionsTest, { id });
  assert.deepEqual(r.warnings, [ORG_TOKEN_WARNING]);
  assert.equal(r.ok, false);
  assert.equal(r.org, null);
  assert.deepEqual(f.leaks(), []);
});

test('connections.test: несуществующий хост → status 0', async () => {
  const f = fakeOrca();
  await assert.rejects(
    f.call(REQUESTS.connectionsTest, { url: 'http://127.0.0.1:1', org: 'acme', token: TOKEN }),
    (e) => {
      assert.equal(e.status, 0);
      return true;
    },
  );
});
