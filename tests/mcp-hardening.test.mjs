import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { createMcpServer, MAX_IN_FLIGHT } from '../worker/mcp-http.mjs';
import { createKeys, KEYS_STORAGE, LOAD_TIMEOUT_MS } from '../worker/mcp-keys.mjs';
import { assemble, MAX_RESULT_CHARS, publicTags } from '../worker/mcp-tools.mjs';
import { request, withAbort } from '../worker/sentry-api.mjs';
import { eventFixture, issueFixture } from './helpers/fake-sentry.mjs';
import { makeWorld, TOKEN, WS1 } from './helpers/mcp-world.mjs';

const ORG = '/api/0/organizations/acme';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let w;
let keys;
let server;
let port;
const logs = [];
before(async () => {
  w = await makeWorld();
  keys = createKeys(w.orca);
  server = createMcpServer({ tools: w.tools, keys, log: (m) => logs.push(m), port: 0, callTimeoutMs: 80 });
  assert.equal((await server.start()).ok, true);
  port = server.port();
  w.sentry.route(`GET ${ORG}/issues/2002/`, () => ({ body: issueFixture(2, { id: '2002' }), delayMs: 400 }));
  w.sentry.route(`GET ${ORG}/issues/2002/events/latest/`, () => ({ body: eventFixture(), delayMs: 400 }));
  w.sentry.route(`GET ${ORG}/issues/1001/`, () => ({ body: issueFixture(1) }));
  w.sentry.route(`GET ${ORG}/issues/1001/events/latest/`, () => ({ body: eventFixture() }));
});
after(async () => {
  await server.close();
  await w.close();
});

function call(path, { method = 'POST', body, headers = {} } = {}) {
  return new Promise((resolve) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        agent: false,
        headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...headers },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          text += c;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // no body
          }
          resolve({ status: res.statusCode, headers: res.headers, body: text, json });
        });
      },
    );
    req.on('error', (error) => resolve({ error }));
    if (payload !== undefined) {
      req.write(payload);
    }
    req.end();
  });
}
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });

test('route shapes: a double slash and an absolute-form target are 404, a percent-encoded key is 401; nothing echoes the key or logs it', async () => {
  const key = await keys.issue({ workspaceId: WS1, agent: 'claude' });
  const ping = rpc(1, 'ping');
  assert.equal((await call(`/mcp/${key}`, { body: ping })).status, 200);
  assert.equal((await call(`//mcp/${key}`, { body: ping })).status, 404);
  assert.equal((await call(`http://127.0.0.1:${port}/mcp/${key}`, { body: ping })).status, 404);
  assert.equal((await call(`/MCP/${key}`, { body: ping })).status, 404);
  assert.equal((await call(`/mcp/${key}%2f`, { body: ping })).status, 401);
  const encoded = `%41${key.slice(1)}`; // the key's first char written as %XX is not the key
  const alt = key[0] === 'A' ? encoded : `%41${key.slice(1)}`;
  const r = await call(`/mcp/${alt}`, { body: ping });
  assert.equal(r.status, 401);
  assert.ok(!r.body.includes(key));
  assert.ok(!logs.join('\n').includes(key), 'a rejected path is never logged with the key');
  assert.ok(!logs.join('\n').includes(TOKEN));
});

test('answers to unauthenticated requests close the connection; a keyed answer keeps it', async () => {
  const key = await keys.issue({ workspaceId: WS1, agent: 'claude' });
  for (const [path, opts] of [
    [`/mcp/${'A'.repeat(43)}`, { body: rpc(1, 'ping') }],
    ['/nope', { body: rpc(1, 'ping') }],
    [`/mcp/${key}`, { method: 'GET' }],
    [`/mcp/${key}`, { body: rpc(1, 'ping'), headers: { origin: 'http://evil.example' } }],
    [`/mcp/${key}`, { body: rpc(1, 'ping'), headers: { host: 'evil.example' } }],
  ]) {
    const r = await call(path, opts);
    assert.ok([401, 403, 404, 405].includes(r.status), `${path} ${r.status}`);
    assert.equal(r.headers.connection, 'close', `${path} ${r.status}`);
  }
});

test('a tool call that outlives its deadline answers "took too long", is aborted, and frees its slot when it has really finished', async () => {
  const key = await keys.issue({ workspaceId: WS1, agent: 'claude' });
  const slow = () =>
    call(`/mcp/${key}`, { body: rpc(1, 'tools/call', { name: 'get_issue', arguments: { issue: '2002' } }) });
  const started = Date.now();
  const first = await slow();
  assert.ok(Date.now() - started < 350, 'answered at the deadline, not when Sentry finally answered');
  assert.equal(first.json.result.isError, true);
  assert.match(first.json.result.content[0].text, /took too long/);
  await wait(150);
  // every slot is free again after the aborted requests are gone: a burst of MAX_IN_FLIGHT calls gets no 429
  const burst = await Promise.all(Array.from({ length: MAX_IN_FLIGHT }, slow));
  assert.ok(
    burst.every((r) => r.status === 200),
    burst.map((r) => r.status).join(),
  );
});

test('withAbort: an aborted scope stops the Sentry request at once with a timeout error code', async () => {
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 40);
  const started = Date.now();
  await assert.rejects(
    withAbort(ctrl.signal, () => request({ url: w.sentry.url, token: TOKEN }, 'organizations/acme/issues/2002/')),
    (e) => e.errorCode === 'timeout',
  );
  assert.ok(Date.now() - started < 300);
  // outside a scope nothing changes
  const plain = await request({ url: w.sentry.url, token: TOKEN }, `organizations/acme/issues/1001/`);
  assert.equal(plain.status, 200);
});

test('keys: a failed storage read caches nothing, never overwrites the stored keys, and a retry merges them', async () => {
  const world = await makeWorld({ connections: [] });
  try {
    const stored = createKeys(world.orca);
    const old = await stored.issue({ workspaceId: WS1, agent: 'claude' });
    await stored.flush();
    const before = structuredClone(world.store.get(KEYS_STORAGE));

    let fail = true;
    const realGet = world.orca.storage.get;
    world.orca.storage.get = async (k) => {
      if (fail) {
        throw new Error('storage is down');
      }
      return realGet(k);
    };
    const writes = [];
    const realSet = world.orca.storage.set;
    world.orca.storage.set = async (k, v) => {
      writes.push(k);
      return realSet(k, v);
    };
    const k = createKeys(world.orca);
    const fresh = await k.issue({ workspaceId: WS1, agent: 'codex' });
    assert.ok(await k.lookup(fresh), 'a key issued while the store is unreadable works from memory');
    assert.equal(await k.lookup(old), null, 'the stored key is unknown while the read fails');
    await k.flush();
    assert.deepEqual(writes, [], 'nothing is written while the store was never read');
    assert.deepEqual(world.store.get(KEYS_STORAGE), before, 'the stored keys are untouched');

    fail = false;
    assert.ok(await k.lookup(old), 'the next use retries the read and finds the stored key');
    await k.flush();
    assert.deepEqual(writes, [KEYS_STORAGE], 'the key issued meanwhile is written after the successful read');
    assert.equal(world.store.get(KEYS_STORAGE).entries.length, 2);
    assert.match(world.logs.join('\n'), /storage read failed: storage is down/);
  } finally {
    await world.close();
  }
});

test('keys: a stuck storage read times out (retried later) and does not stop issuing or serving', async () => {
  const world = await makeWorld({ connections: [] });
  try {
    world.orca.storage.get = () => new Promise(() => {});
    const k = createKeys(world.orca, { loadTimeoutMs: 60 });
    const key = await k.issue({ workspaceId: WS1, agent: 'claude' });
    const started = Date.now();
    assert.ok(await k.lookup(key));
    assert.ok(Date.now() - started < 1000);
    assert.ok(LOAD_TIMEOUT_MS >= 1000);
    assert.match(world.logs.join('\n'), /storage read failed: timeout/);
  } finally {
    await world.close();
  }
});

test('keys: clear() forgets keys in memory and storage, and a read that was in flight does not bring them back', async () => {
  const world = await makeWorld({ connections: [] });
  try {
    const a = createKeys(world.orca);
    const key = await a.issue({ workspaceId: WS1, agent: 'claude' });
    await a.flush();
    assert.ok(world.store.has(KEYS_STORAGE));
    const b = createKeys(world.orca);
    const pending = b.load();
    assert.equal(await b.clear(), 0);
    await pending;
    assert.equal(world.store.has(KEYS_STORAGE), false, 'storage entry deleted');
    assert.equal(await b.lookup(key), null, 'the stale in-flight read was ignored');
    assert.equal(await a.clear(), 1);
    assert.equal(await a.lookup(key), null);
  } finally {
    await world.close();
  }
});

test('tags: personal tags (user, user.*, ip, email, username, client_ip…) never reach the agent', async () => {
  const keep = [
    { key: 'environment', value: 'prod' },
    { key: 'release', value: '1' },
    { key: 'zip', value: 'z' },
    { key: 'browser.name', value: 'c' },
  ];
  const drop = [
    'user',
    'USER',
    'user.email',
    'user.id',
    'user_id',
    'client_ip',
    'ip',
    'ip_address',
    'geo.ip',
    'email',
    'username',
    'sentry:user',
  ].map((key) => ({ key, value: 'secret-person' }));
  assert.deepEqual(publicTags([...drop, ...keep, null, 5]), keep);
  assert.deepEqual(publicTags(undefined), []);

  const ev = eventFixture();
  ev.tags = [...drop, ...keep];
  w.sentry.route(`GET ${ORG}/issues/1001/events/latest/`, () => ({ body: ev }));
  w.sentry.route(`GET ${ORG}/issues/1001/events/`, () => ({ body: [{ ...eventFixture(), tags: [...drop, ...keep] }] }));
  for (const [tool, args] of [
    ['get_issue', { issue: '1001' }],
    ['list_events', { issue: '1001' }],
  ]) {
    const text = await w.tools.dispatch({ tool, args, workspaceId: WS1 });
    assert.ok(!text.includes('secret-person'), tool);
    assert.match(text, /tag\.environment: prod/, tool);
  }
});

test('assemble: stops at the first block that does not fit, so a later small block never jumps the order', () => {
  const big = 'x'.repeat(MAX_RESULT_CHARS - 5);
  const out = assemble(['first', big, 'tiny']);
  assert.equal(out, 'first\n\n(2 more blocks omitted: output limit)');
  assert.equal(assemble(['a', 'b']), 'a\n\nb');
});

test('a real Orca workspace id (project id and an absolute path with spaces) is kept for the key; a control character is not', async () => {
  const id = 'bf3e86fc-1467-4be9-acb1-39e0443a461e::/Users/some one/orca/workspaces/orca-sentry/orc-52';
  const key = await keys.issue({ workspaceId: id, agent: 'claude' });
  assert.equal((await keys.lookup(key))?.workspaceId, id);
  const bad = await keys.issue({ workspaceId: 'a\nb', agent: 'claude' });
  assert.equal((await keys.lookup(bad))?.workspaceId, null);
});
