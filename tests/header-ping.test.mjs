// Версия воркера в шапке при hasOrca === true: шапка сама запрашивает ping, checkWorker делит с ней одну загрузку.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { installFakePage } from './helpers/fake-page.mjs';

const { slots } = installFakePage();
console.warn = () => {};
// transport.js вычисляет hasOrca при загрузке: window.orca должен быть до импорта.
globalThis.window = { orca: {}, innerWidth: 1200 };

const { REQ } = await import('../panel/core/transport.js');
Object.assign(REQ, REQUESTS);
const { Header } = await import('../panel/layouts/header.js');
const { checkWorker } = await import('../panel/shell.js');
const { connState } = await import('../panel/core/conn.js');
const { router } = await import('../panel/core/router.js');

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const setup = (ping) => {
  const calls = [];
  const toasts = [];
  const query = createQueryKit({
    request: async (name) => {
      calls.push(name);
      return name === REQ.ping ? ping.promise : { connections: [], activeId: null };
    },
    focus: false,
  });
  after(() => query.destroy());
  const ctx = Object.freeze({
    query,
    router,
    stores: { ui: createStore({ refreshKeys: {} }, { name: 'ui' }), conn: createStore(connState(), { name: 'conn' }) },
    overlays: { toast: (msg, kind) => toasts.push([msg, kind]) },
  });
  return { ctx, calls, toasts };
};

test('Header (hasOrca): шапка сама запрашивает ping, checkWorker склеивается с ним — один запрос, версия в шапке, тостов нет', async () => {
  const ping = deferred();
  const { ctx, calls, toasts } = setup(ping);
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  const checked = checkWorker(ctx);
  await tick();
  assert.equal(calls.filter((c) => c === REQ.ping).length, 1, 'одна загрузка на двоих');
  assert.equal(header.$('.version'), null);
  ping.resolve({ ok: true, version: '9.9.9' });
  await checked;
  await tick();
  assert.equal(header.$('.version').text, 'v9.9.9');
  assert.deepEqual(toasts, []);
  header.destroy();
});

test('checkWorker: воркер не ответил — один тост workerNoReply с текстом ошибки, шапка без версии', async () => {
  const ping = deferred();
  const { ctx, calls, toasts } = setup(ping);
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  const checked = checkWorker(ctx);
  ping.reject(new Error('worker is down'));
  await checked;
  await tick();
  assert.equal(calls.filter((c) => c === REQ.ping).length, 1);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0][1], 'error');
  assert.ok(toasts[0][0].includes('toast.workerNoReply'));
  assert.equal(header.$('.version'), null);
  header.destroy();
});
