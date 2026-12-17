import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectDevtools, connectQueryDevtools } from '../kit/panel/devtools.js';
import { createLogger } from '../kit/panel/logger.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'sntrys_SUPER-SECRET-TOKEN';

/** Фейковое расширение DevTools: всё, что «ушло наружу», лежит в массивах. */
const fakeExt = () => {
  const ext = { inits: [], sends: [], subs: [], connected: [], unsubscribed: 0 };
  ext.connect = (opts) => {
    ext.connected.push(opts);
    return {
      init: (s) => ext.inits.push(s),
      send: (a, s) => ext.sends.push([a, s]),
      subscribe: (fn) => {
        ext.subs.push(fn);
        return () => ext.unsubscribed++;
      },
    };
  };
  return ext;
};

function kitWith(t) {
  const kit = createQueryKit({
    request: async (name, input) => ({ echo: input, name }),
    focus: false,
  });
  t.after(() => kit.destroy());
  return kit;
}

test('logger: пока не включён — молчит; включается флагом на каждую запись', () => {
  const out = [];
  let on = false;
  const log = createLogger({ enabled: () => on, sink: { log: (...a) => out.push(a) } });
  log.debug('a');
  on = true;
  log.debug('b', 1);
  assert.deepEqual(out, [['[kit]', 'b', 1]]);
  const prev = globalThis.__kitDebug;
  globalThis.__kitDebug = false;
  const quiet = [];
  createLogger({ sink: { log: (...a) => quiet.push(a) } }).debug('x');
  assert.equal(quiet.length, 0);
  globalThis.__kitDebug = prev;
});

test('logger.attachStore: имя store, действие и только имена изменённых полей; отписка', () => {
  const out = [];
  const log = createLogger({ enabled: () => true, sink: { log: (...a) => out.push(a) } });
  const store = createStore({ filters: { q: 'secretish' }, n: 1 }, { name: 'list' });
  const off = log.attachStore(store);
  store.set({ filters: { q: 'x' } }, 'list/filters');
  assert.deepEqual(out, [['[kit]', 'list ← list/filters', { changed: ['filters'] }]]);
  assert.doesNotMatch(JSON.stringify(out), /secretish|"x"/, 'значения полей не пишутся');
  off();
  store.set({ n: 2 });
  assert.equal(out.length, 1);
});

test('logger.attachQuery: запросы — имя, вход, статус и время, без data; мутации — только имя и статус', async (t) => {
  const out = [];
  const log = createLogger({ enabled: () => true, sink: { log: (...a) => out.push(a.join(' ')) } });
  const kit = kitWith(t);
  const off = log.attachQuery(kit);
  kit.observe({ key: ['issues.get', { id: '1' }] }, () => {});
  await tick();
  assert.ok(
    out.some((l) => /issues\.get \{"id":"1"\} fetch/.test(l)),
    out.join('\n'),
  );
  assert.ok(
    out.some((l) => /issues\.get \{"id":"1"\} → success \d+ms/.test(l)),
    out.join('\n'),
  );
  assert.doesNotMatch(out.join('\n'), /echo/, 'data не логируется');
  out.length = 0;
  await kit.mutation({ name: 'connections.save', secret: true }).mutate({ token: TOKEN, name: 'x' });
  assert.deepEqual(out, ['[kit] mutation connections.save → pending', '[kit] mutation connections.save → success']);
  off();
  out.length = 0;
  kit.observe({ key: ['issues.get', { id: '2' }] }, () => {});
  await tick();
  assert.equal(out.length, 0);
});

test('секреты: токен connections.save не попадает ни в логгер, ни в DevTools (store и query), ни в MutationCache', async (t) => {
  const out = [];
  const log = createLogger({ enabled: () => true, sink: { log: (...a) => out.push(a) } });
  const ext = fakeExt();
  const kit = kitWith(t);
  log.attachQuery(kit);
  connectQueryDevtools(kit, { ext });
  const store = createStore({ phase: 'idle' }, { name: 'conn' });
  log.attachStore(store);
  connectDevtools(store, { ext });

  const save = kit.mutation({ name: 'connections.save', secret: true });
  const pending = save.mutate({ token: TOKEN, url: 'https://sentry.example' });
  assert.ok(
    kit.client
      .getMutationCache()
      .getAll()
      .some((m) => m.state.variables?.token === TOKEN),
    'пока идёт — переменные в кеше (иначе мутация не выполнится)',
  );
  await pending;
  store.set({ phase: 'saved' }, 'conn/saved');
  await tick();

  const cache = kit.client.getMutationCache().getAll();
  assert.equal(cache.length, 0, 'secret: true — запись убрана из MutationCache после завершения');
  assert.doesNotMatch(JSON.stringify(cache), new RegExp(TOKEN));
  assert.doesNotMatch(JSON.stringify(out), new RegExp(TOKEN), 'логгер');
  assert.doesNotMatch(JSON.stringify([ext.inits, ext.sends]), new RegExp(TOKEN), 'DevTools');
  assert.doesNotMatch(JSON.stringify([out, ext.sends]), /sentry\.example/, 'и прочие variables тоже');
  assert.ok(
    ext.sends.some(([a]) => a.type === 'mutation connections.save → success'),
    'мутация видна по имени и статусу',
  );
});

test('секреты: мутация без secret остаётся в кеше как обычно (контроль теста выше)', async (t) => {
  const kit = kitWith(t);
  await kit.mutation({ name: 'issues.update' }).mutate({ ids: ['1'] });
  assert.equal(kit.client.getMutationCache().getAll().length, 1);
});

test('secret: ошибка мутации тоже убирает запись из MutationCache; gcTime 0 и meta.secret выставлены', async (t) => {
  const kit = createQueryKit({
    request: async () => {
      throw new Error('[sentry_unauthorized] no');
    },
    focus: false,
  });
  t.after(() => kit.destroy());
  const m = kit.mutation({ name: 'connections.test', secret: true, meta: { a: 1 } });
  const p = m.mutate({ token: TOKEN });
  const [mutation] = kit.client.getMutationCache().getAll();
  assert.notEqual(mutation.options.gcTime, 0, 'gcTime 0 + reset зациклили бы scheduleGc у идущей мутации');
  assert.deepEqual(mutation.meta, { a: 1, secret: true });
  await assert.rejects(p, /sentry_unauthorized/);
  assert.equal(kit.client.getMutationCache().getAll().length, 0);
  assert.equal(m.result.status, 'error', 'статус наблюдателя при этом доступен');
});

test('connectDevtools: без расширения — no-op и пустая отписка, ошибок нет', () => {
  const store = createStore({ a: 1 }, { name: 's' });
  const off = connectDevtools(store, { ext: undefined });
  assert.equal(typeof off, 'function');
  store.set({ a: 2 });
  off();
  assert.equal(typeof connectQueryDevtools({}, { ext: undefined }), 'function');
  assert.equal(typeof connectDevtools(store, { ext: {} }), 'function');
  assert.equal(typeof connectDevtools(store), 'function', 'и с глобальным расширением по умолчанию — его в Node нет');
});

test('connectDevtools: init, send на каждый set, jump = полная замена без повторного send, отписка', () => {
  const ext = fakeExt();
  const store = createStore({ a: 1, b: 1 }, { name: 'list' });
  const off = connectDevtools(store, { ext });
  assert.deepEqual(ext.connected, [{ name: 'list' }]);
  assert.deepEqual(ext.inits, [{ a: 1, b: 1 }]);
  store.set({ a: 2 }, 'list/a');
  store.set({ b: 5 });
  assert.deepEqual(ext.sends, [
    [{ type: 'list/a' }, { a: 2, b: 1 }],
    [{ type: 'set' }, { a: 2, b: 5 }],
  ]);
  ext.subs[0]({ type: 'DISPATCH', payload: { type: 'JUMP_TO_STATE' }, state: JSON.stringify({ a: 1 }) });
  assert.deepEqual(store.get(), { a: 1 }, 'замена, а не слияние');
  assert.equal(ext.sends.length, 2, 'прыжок не засоряет историю');
  ext.subs[0]({ type: 'DISPATCH', payload: { type: 'JUMP_TO_ACTION' }, state: JSON.stringify({ a: 7 }) });
  assert.deepEqual(store.get(), { a: 7 });
  ext.subs[0]({ type: 'DISPATCH', payload: { type: 'JUMP_TO_STATE' }, state: '{broken' });
  ext.subs[0]({ type: 'ACTION' });
  ext.subs[0](undefined);
  assert.deepEqual(store.get(), { a: 7 }, 'мусор от расширения игнорируется');
  off();
  store.set({ a: 8 });
  assert.equal(ext.sends.length, 2);
  assert.equal(ext.unsubscribed, 1);
});

test('connectQueryDevtools: в DevTools — только метаданные запросов, данные и ошибки-объекты не уходят', async (t) => {
  const ext = fakeExt();
  const kit = createQueryKit({
    request: async (name) => {
      if (name === 'bad') {
        throw new Error('[sentry_not_found] gone');
      }
      return { huge: 'EVENT-PAYLOAD' };
    },
    focus: false,
  });
  t.after(() => kit.destroy());
  const off = connectQueryDevtools(kit, { ext, name: 'q' });
  assert.deepEqual(ext.connected, [{ name: 'q' }]);
  kit.observe({ key: ['issues.event', { id: '1' }] }, () => {});
  kit.observe({ key: ['bad', {}] }, () => {});
  await tick();
  const last = ext.sends.at(-1)[1];
  const entries = Object.values(last);
  assert.equal(entries.length, 2);
  assert.deepEqual(Object.keys(entries[0]).sort(), ['error', 'fetchStatus', 'status', 'updatedAt']);
  assert.ok(entries.some((e) => e.status === 'success' && e.error === null));
  assert.ok(entries.some((e) => e.status === 'error' && e.error === '[sentry_not_found] gone'));
  assert.doesNotMatch(JSON.stringify(ext.sends), /EVENT-PAYLOAD/);
  off();
  const n = ext.sends.length;
  kit.observe({ key: ['issues.event', { id: '2' }] }, () => {});
  await tick();
  assert.equal(ext.sends.length, n);
});
