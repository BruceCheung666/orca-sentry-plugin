import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Outlet } from '../kit/panel/component.js';
import { connectQueryDevtools } from '../kit/panel/devtools.js';
import { createLogger } from '../kit/panel/logger.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
console.warn = () => {};
// Диалог (core/overlays.js) ищет оверлеи по документу: подмена ровно тех методов, которых он касается.
doc.querySelector = () => null;
doc.querySelectorAll = (sel) => (sel.includes('.overlay') ? doc.body.querySelectorAll('.overlay') : []);
doc.removeEventListener = () => {};

const { REQ } = await import('../panel/core/transport.js');
Object.assign(REQ, REQUESTS);
const { CONNECTIONS_OPTS, cardState, keys, listState, notifyState, timeoutOf } = await import(
  '../panel/core/queries.js'
);
const { connState, currentConn, pickConn, pinTo, settleConn } = await import('../panel/core/conn.js');
const { createRouter } = await import('../panel/core/router.js');
const { wireEvents } = await import('../panel/shell.js');
const { ConnectionsScreen, viewConnections } = await import('../panel/views/connections.js');
const { Notice } = await import('../panel/views/notice.js');

globalThis.window = { innerWidth: 1200 };

const TOKEN = 'sntryu_TEST-ONLY-NOT-A-REAL-TOKEN';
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
const fail = (code, text = 'boom') => Object.assign(new Error(`[${code}] ${text}`), { code });
const conn = (id, extra = {}) => ({
  id,
  name: `Conn ${id}`,
  url: 'https://sentry.example',
  org: 'acme',
  hasToken: true,
  ...extra,
});
const LIST = { connections: [conn('c1'), conn('c2')], activeId: 'c1' };

const kits = [];
after(() => {
  for (const kit of kits) {
    kit.destroy();
  }
});

function setup(handlers = {}) {
  const calls = [];
  const toasts = [];
  const logs = [];
  const listeners = new Map();
  const bus = {
    on: (name, fn) => {
      listeners.set(name, [...(listeners.get(name) ?? []), fn]);
    },
    emit: (name, payload) => {
      for (const fn of listeners.get(name) ?? []) {
        fn(payload);
      }
    },
  };
  const all = { [REQ.connectionsList]: () => LIST, ...handlers };
  const request = async (name, input, timeoutMs) => {
    calls.push([name, input, timeoutMs]);
    return all[name](input, calls.filter((c) => c[0] === name).length);
  };
  const log = createLogger({ enabled: () => true, sink: { log: (...a) => logs.push(a) } });
  const query = createQueryKit({ request, timeoutOf, focus: false, on: bus.on, log });
  kits.push(query);
  log.attachQuery(query);
  const router = createRouter('connections');
  const renders = [];
  router.mount(() => renders.push(router.current.name));
  const stores = {
    ui: createStore({ refreshKeys: {} }, { name: 'ui', strict: true }),
    card: createStore(cardState(), { name: 'card', strict: true }),
    list: createStore(listState(), { name: 'list', strict: true }),
    conn: createStore(connState(), { name: 'conn', strict: true }),
    notify: createStore(notifyState(), { name: 'notify', strict: true }),
  };
  for (const store of Object.values(stores)) {
    log.attachStore(store);
  }
  const ctx = Object.freeze({
    query,
    log,
    request,
    router,
    stores,
    overlays: { toast: (msg, kind) => toasts.push([msg, kind]) },
  });
  // Фейковое расширение DevTools: всё, что «ушло наружу», лежит в массивах.
  const ext = { sends: [], inits: [] };
  ext.connect = () => ({ init: (s) => ext.inits.push(s), send: (a, s) => ext.sends.push([a, s]), subscribe() {} });
  connectQueryDevtools(query, { ext });
  wireEvents(ctx); // те же подписки на события воркера, что в app.js
  return { ctx, calls, toasts, logs, query, bus, renders, stores, ext };
}

/** Всё, куда токен попасть не должен: stores, кеш запросов, лог, DevTools и тосты; MutationCache — отдельной проверкой. */
const outsideDom = ({ stores, query, logs, ext, toasts }) => ({
  stores: JSON.stringify(Object.values(stores).map((s) => s.get())),
  'query cache': JSON.stringify(
    query.client
      .getQueryCache()
      .getAll()
      .map((q) => [q.queryKey, q.state.data, q.state.error?.message]),
  ),
  log: JSON.stringify(logs),
  devtools: JSON.stringify([ext.inits, ext.sends]),
  toasts: JSON.stringify(toasts),
});
const assertNoToken = (env, when) => {
  for (const [label, haystack] of Object.entries(outsideDom(env))) {
    assert.ok(!haystack.includes(TOKEN), `токена нет: ${label} (${when})`);
  }
};

const mountScreen = async (ctx) => {
  const out = await viewConnections(ctx);
  assert.equal(out.Cls, ConnectionsScreen);
  const main = new Outlet(slots.main, 'main');
  const screen = main.show(out.Cls, ctx, out.props);
  await tick();
  return { main, screen };
};
const rows = (screen) => screen.$$('.conn');
const names = (screen) => rows(screen).map((r) => r.querySelector('.conn-name').text);
const activeNames = (screen) =>
  rows(screen)
    .filter((r) => r.cls.includes('active'))
    .map((r) => r.querySelector('.conn-name').text);
const callsOf = (calls, name) => calls.filter((c) => c[0] === name);

test('pickConn: закреплённое (таб) побеждает активное; пропавшее — активное; сайдбар pinnedId не читает', () => {
  const data = { connections: [conn('a'), conn('b')], activeId: 'a' };
  assert.equal(pickConn(data, { pinConn: true, pinnedId: 'b' }).id, 'b');
  assert.equal(pickConn(data, { pinConn: true, pinnedId: 'gone' }).id, 'a');
  assert.equal(pickConn(data, { pinConn: false, pinnedId: 'b' }).id, 'a', 'сайдбар следует активному');
  assert.equal(pickConn({ connections: [conn('a')], activeId: null }, connState()), null);
  assert.equal(pickConn({ connections: [], activeId: null }, { pinConn: true, pinnedId: 'a' }), null);
});

test('settleConn: в табе выбранное запоминается закреплённым (пропавшее — активным), в сайдбаре store не меняется; currentConn — по кешу', () => {
  const { ctx, query, stores } = setup();
  const data = { connections: [conn('a'), conn('b')], activeId: 'a' };
  assert.equal(currentConn(ctx), null, 'кеша списка нет');
  query.client.setQueryData(keys.connections(), data);
  assert.equal(settleConn(ctx, data).id, 'a');
  assert.deepEqual(stores.conn.get(), { pinConn: false, pinnedId: null }, 'сайдбар store не пишет');

  stores.conn.set({ pinConn: true });
  pinTo(ctx, 'b');
  assert.equal(currentConn(ctx).id, 'b');
  assert.equal(settleConn(ctx, data).id, 'b');
  pinTo(ctx, 'gone');
  assert.equal(settleConn(ctx, data).id, 'a');
  assert.equal(stores.conn.get().pinnedId, 'a', 'закрепление переехало на активное и осталось за ним');
});

test('ConnectionsScreen: viewConnections читает список один раз, экран рисует строки, активная отмечена; в табе подсвечено закреплённое', async () => {
  const { ctx, calls, stores } = setup();
  const { screen, main } = await mountScreen(ctx);
  assert.equal(screen.slotName, 'main');
  assert.deepEqual(names(screen), ['Conn c1', 'Conn c2']);
  assert.deepEqual(activeNames(screen), ['Conn c1']);
  assert.equal(callsOf(calls, REQ.connectionsList).length, 1, 'один запрос на страницу: fetch и наблюдатель делят его');
  main.clear();
  stores.conn.set({ pinConn: true, pinnedId: 'c2' });
  const tab = await mountScreen(ctx);
  assert.deepEqual(activeNames(tab.screen), ['Conn c2'], 'таб: закреплённое побеждает активное');
  tab.main.clear();
});

test('setActive: подсветка активной строки до ответа не меняется (сайдбар и таб), после ответа и router.render — новая', async () => {
  for (const pinMode of [false, true]) {
    const gate = deferred();
    let active = 'c1';
    const { ctx, stores, renders } = setup({
      [REQ.connectionsList]: () => ({ ...LIST, activeId: active }),
      [REQ.connectionsSetActive]: () => gate.promise,
    });
    stores.conn.set({ pinConn: pinMode });
    const { screen, main } = await mountScreen(ctx);
    const before = activeNames(screen);
    const activating = screen.activate(conn('c2'));
    await tick();
    assert.equal(stores.conn.get().pinnedId, 'c2', 'закрепление ставится сразу');
    assert.deepEqual(activeNames(screen), before, `подсветка до ответа не меняется (pin=${pinMode})`);
    active = 'c2';
    gate.resolve({ ok: true });
    await activating;
    await tick();
    assert.deepEqual(renders, ['connections'], 'после ответа — router.render');
    main.clear();
    const next = await mountScreen(ctx); // router.render перемонтирует экран маршрута
    assert.deepEqual(activeNames(next.screen), ['Conn c2']);
    next.main.clear();
  }
});

test('ConnectionsScreen: нет подключений — приглашение добавить; ошибка чтения — узел «Повторить», экран не монтируется', async () => {
  const empty = setup({ [REQ.connectionsList]: () => ({ connections: [], activeId: null }) });
  const { screen, main } = await mountScreen(empty.ctx);
  assert.ok(screen.$('.empty'));
  assert.equal(screen.$('.empty-title').text, 'connections.empty');
  main.clear();

  const broken = setup({ [REQ.connectionsList]: () => Promise.reject(fail('invalid_input', 'нет связи')) });
  const out = await viewConnections(broken.ctx);
  assert.equal(out.Cls, Notice, 'ошибка — описание Notice, а не экрана подключений');
  const failed = new Outlet(slots.main, 'main');
  const notice = failed.show(out.Cls, broken.ctx, out.props);
  assert.ok(notice.root.text.includes('нет связи'));
  notice.$('.btn').emit('click');
  assert.deepEqual(broken.renders, ['connections'], '«Повторить» перерисовывает экран маршрута');
  failed.clear();
});

test('connections.save: вход и таймаут, токен не остаётся ни в store, ни в кеше мутаций, ни в логе и DevTools; список перечитан', async () => {
  const gate = deferred();
  const listGate = deferred();
  let n = 0;
  const env = setup({
    [REQ.connectionsSave]: () => gate.promise,
    [REQ.connectionsList]: () => {
      n++;
      return n === 1 ? LIST : listGate.promise;
    },
  });
  const { ctx, calls, logs, query } = env;
  const { screen, main } = await mountScreen(ctx);
  const input = { name: 'N', url: 'https://sentry.example', org: 'acme', token: TOKEN };

  const saving = screen.save(input);
  await tick();
  const [saveCall] = callsOf(calls, REQ.connectionsSave);
  assert.deepEqual(saveCall[1], input, 'в воркер токен уходит');
  assert.equal(saveCall[2], undefined, 'save — умолчание транспорта');
  const pending = query.client.getMutationCache().getAll();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].meta.secret, true, 'идущая мутация помечена secret');
  assertNoToken(env, 'пока save идёт'); // токен в MutationCache допустим только пока вызов идёт — вне его его нет

  gate.resolve({ id: 'c3', ...LIST });
  await saving;
  // Перечитывание списка ещё висит (listGate), а запись с токеном из MutationCache уже ушла: onSettled не ждёт invalidate.
  assert.equal(query.client.getMutationCache().getAll().length, 0, 'запись save выброшена сразу после ответа');
  assert.equal(callsOf(calls, REQ.connectionsList).length, 2, 'onSettled запустил перечитывание списка');
  listGate.resolve({ connections: [...LIST.connections, conn('c3')], activeId: 'c1' });
  await tick();
  assert.deepEqual(names(screen), ['Conn c1', 'Conn c2', 'Conn c3'], 'экран перерисован по кешу');
  assertNoToken(env, 'после success');
  assert.ok(
    logs.some((l) => JSON.stringify(l).includes(REQ.connectionsSave)),
    'мутация в логе — по имени',
  );
  main.clear();
});

test('connections.save/test: ошибка — токена нет в кеше мутаций и логе, ошибка доходит до диалога, список всё равно перечитан (save)', async () => {
  const gate = deferred();
  const env = setup({
    [REQ.connectionsSave]: () => gate.promise,
    [REQ.connectionsTest]: () => Promise.reject(fail('timeout', 'slow')),
  });
  const { ctx, calls, query } = env;
  const { screen, main } = await mountScreen(ctx);
  const input = { name: 'N', url: 'https://sentry.example', org: 'acme', token: TOKEN };
  const saving = assert.rejects(screen.save(input), /bad org/);
  await tick();
  assert.equal(query.client.getMutationCache().getAll()[0].meta.secret, true, 'идущая мутация помечена secret');
  assertNoToken(env, 'пока save идёт');
  gate.reject(fail('invalid_input', 'bad org'));
  await saving;
  assert.equal(query.client.getMutationCache().getAll().length, 0, 'запись save выброшена сразу после ошибки');
  await assert.rejects(screen.test(input), /slow/);
  await tick();
  assert.equal(query.client.getMutationCache().getAll().length, 0, 'ни save, ни test не остались в кеше мутаций');
  assert.equal(callsOf(calls, REQ.connectionsTest)[0][2], 40000, 'test — таймаут двух запросов к Sentry');
  assert.equal(callsOf(calls, REQ.connectionsList).length, 2, 'после неудачного save список перечитан');
  assertNoToken(env, 'после error save и test');
  // Следующая мутация не залипла: те же вызовы работают снова.
  await assert.rejects(screen.test(input), /slow/);
  main.clear();
});

test('connections.test из меню строки: по id, тост ok / warn / error; список не перечитывается', async () => {
  let mode = 'ok';
  const { ctx, calls, toasts } = setup({
    [REQ.connectionsTest]: () => {
      if (mode === 'fail') {
        return Promise.reject(fail('sentry_unauthorized', 'nope'));
      }
      return { ok: true, org: { name: 'Acme', slug: 'acme' }, scopes: [], warnings: mode === 'warn' ? ['x'] : [] };
    },
  });
  const { screen, main } = await mountScreen(ctx);
  await screen.check(LIST.connections[0]);
  assert.deepEqual(callsOf(calls, REQ.connectionsTest)[0].slice(1), [{ id: 'c1' }, 40000]);
  assert.equal(toasts.at(-1)[0], 'connections.workingOrg');
  mode = 'warn';
  await screen.check(LIST.connections[0]);
  assert.equal(toasts.at(-1)[1], 'warn');
  mode = 'fail';
  await screen.check(LIST.connections[0]);
  assert.deepEqual(toasts.at(-1), ['Conn c1: [sentry_unauthorized] nope', 'error']);
  assert.equal(callsOf(calls, REQ.connectionsList).length, 1);
  main.clear();
});

test('connections.delete и setActive: запрос, тост, перерисовка маршрута, список перечитан; ошибка — тост, экран и кнопки живы', async () => {
  let failing = false;
  let n = 0;
  const { ctx, calls, toasts, renders, stores, query } = setup({
    [REQ.connectionsList]: () => {
      n++;
      return n === 1 ? LIST : { connections: [conn('c1')], activeId: 'c1' };
    },
    [REQ.connectionsDelete]: () => (failing ? Promise.reject(fail('network_error', 'down')) : { ok: true }),
    [REQ.connectionsSetActive]: () => (failing ? Promise.reject(fail('network_error', 'down')) : { ok: true }),
  });
  const { screen, main } = await mountScreen(ctx);

  await screen.remove(LIST.connections[1]);
  assert.deepEqual(callsOf(calls, REQ.connectionsDelete)[0].slice(1, 2), [{ id: 'c2' }]);
  assert.deepEqual(renders, ['connections']);
  assert.equal(toasts.at(-1)[0], 'toast.connectionDeleted');
  await tick();
  assert.deepEqual(names(screen), ['Conn c1'], 'список перечитан и экран перерисован');

  failing = true;
  await screen.remove(LIST.connections[0]);
  assert.equal(toasts.at(-1)[1], 'error');
  assert.equal(renders.length, 2, 'после ошибки маршрут перерисован тоже');
  assert.equal(
    query.client
      .getMutationCache()
      .getAll()
      .some((m) => m.state.status === 'pending'),
    false,
    'идущих мутаций нет — кнопки не залипают',
  );

  // setActive: закрепление ставится до ответа (таб), ошибка его не откатывает — как раньше.
  await screen.activate(conn('c2'));
  assert.equal(stores.conn.get().pinnedId, 'c2');
  assert.equal(toasts.at(-1)[1], 'error');
  failing = false;
  await screen.activate(conn('c1'));
  assert.equal(stores.conn.get().pinnedId, 'c1');
  assert.deepEqual(
    callsOf(calls, REQ.connectionsSetActive).map((c) => c[1]),
    [{ id: 'c2' }, { id: 'c1' }],
  );
  assert.equal(renders.length, 4);
  main.clear();
});

test('connections.changed (другая панель): список инвалидируется, экран перерисован по новым данным, маршрут перерисован; уход с экрана — наблюдатель снят', async () => {
  let n = 0;
  const { ctx, calls, bus, renders } = setup({
    [REQ.connectionsList]: () => {
      n++;
      return n === 1 ? LIST : { connections: [conn('c2')], activeId: 'c2' };
    },
  });
  const { screen, main } = await mountScreen(ctx);
  bus.emit('connections.changed', {});
  await tick();
  assert.deepEqual(renders, ['connections']);
  assert.deepEqual(names(screen), ['Conn c2']);
  assert.deepEqual(activeNames(screen), ['Conn c2']);
  main.clear();
  bus.emit('connections.changed', {});
  await tick();
  assert.equal(
    callsOf(calls, REQ.connectionsList).length,
    2,
    'без экрана список не перезапрашивается (stale, не active)',
  );
  assert.equal(
    ctx.query.client.getQueryState(keys.connections()).isInvalidated,
    true,
    'помечен устаревшим: следующий fetch перечитает',
  );
  await ctx.query.fetch(keys.connections(), CONNECTIONS_OPTS);
  assert.equal(callsOf(calls, REQ.connectionsList).length, 3);
});

test('ConnectionsScreen: ошибка перечитывания при данных — список остаётся, один тост; ошибка без данных — «Повторить» работает', async () => {
  let failing = false;
  const { ctx, toasts, bus } = setup({
    [REQ.connectionsList]: () => (failing ? Promise.reject(fail('invalid_input', 'later')) : LIST),
  });
  const { screen, main } = await mountScreen(ctx);
  failing = true;
  bus.emit('connections.changed', {});
  await tick(40);
  assert.deepEqual(names(screen), ['Conn c1', 'Conn c2'], 'прежние данные на месте');
  assert.equal(toasts.filter(([, kind]) => kind === 'error').length, 1);
  main.clear();
});

const findAll = (node, pred) => [...(pred(node) ? [node] : []), ...node.children.flatMap((c) => findAll(c, pred))];

test('диалог подключения сквозь форму: «Проверить» и «Сохранить» шлют токен из поля; ошибка — в статусе диалога, не в тосте; токена нигде нет', async () => {
  let saveFails = true;
  const env = setup({
    [REQ.connectionsTest]: () => Promise.reject(fail('timeout', 'slow')),
    [REQ.connectionsSave]: () =>
      saveFails
        ? Promise.reject(fail('invalid_input', 'bad org'))
        : { id: 'c3', connections: [conn('c3')], activeId: 'c3' },
  });
  const { ctx, calls, toasts, renders } = env;
  const { screen, main } = await mountScreen(ctx);

  const edited = screen.edit(); // новое подключение: пустая форма
  const overlay = doc.body.querySelectorAll('.overlay')[0];
  const form = overlay.children[0];
  const inputs = findAll(form, (n) => n.tag === 'input');
  assert.equal(inputs.length, 4, 'name, url, org, token');
  assert.equal(inputs[3].attrs.type, 'password', 'токен — поле password');
  inputs[0].value = 'Prod';
  inputs[1].value = 'https://sentry.example';
  inputs[2].value = 'acme';
  inputs[3].value = `  ${TOKEN}  `;
  const status = overlay.querySelector('.dialog-status');
  const button = (label) => findAll(form, (n) => n.tag === 'button' && n.text === label)[0];

  button('common.check').emit('click');
  await tick();
  const testCall = callsOf(calls, REQ.connectionsTest)[0];
  assert.deepEqual(testCall[1], {
    id: undefined,
    name: 'Prod',
    url: 'https://sentry.example',
    org: 'acme',
    token: TOKEN,
  });
  assert.equal(testCall[2], 40000);
  assert.ok(status.text.includes('slow'), 'ошибка проверки — в статусе диалога');
  assert.deepEqual(toasts, [], 'и не в тосте');

  form.emit('submit', { preventDefault() {} });
  await tick();
  assert.ok(status.text.includes('bad org'), 'ошибка save — в статусе диалога');
  assert.deepEqual(toasts, []);
  assert.equal(doc.body.querySelectorAll('.overlay').length, 1, 'диалог остался открытым');
  assertNoToken(env, 'после ошибок формы');
  assert.equal(env.query.client.getMutationCache().getAll().length, 0);

  saveFails = false;
  form.emit('submit', { preventDefault() {} });
  await edited;
  assert.equal(doc.body.querySelectorAll('.overlay').length, 0, 'диалог закрыт');
  assert.equal(toasts.at(-1)[0], 'toast.connectionAdded');
  assert.equal(ctx.router.current.name, 'issues', 'первое подключение — сразу к списку');
  assert.deepEqual(renders, ['issues']);
  assertNoToken(env, 'после сохранения');
  main.clear();
});

test('wireEvents: issues.changed { fresh } — только store notify (ни запросов, ни render); { ids } — перечитывание кеша; connections.changed — инвалидация и render', async () => {
  const { ctx, calls, bus, renders, stores } = setup({
    [REQ.issuesGet]: ({ id }) => ({ id, title: 'T', status: 'resolved' }),
  });
  await ctx.query.fetch(keys.connections(), CONNECTIONS_OPTS);
  const before = calls.length;
  bus.emit('issues.changed', { fresh: 2, checkedAt: 9 });
  await tick();
  assert.deepEqual(stores.notify.get(), { checkedAt: 9, unseen: 2 });
  assert.equal(calls.length, before, 'поллер не делает запросов');
  assert.deepEqual(renders, [], 'и не перерисовывает маршрут');
  assert.equal(ctx.query.client.getQueryState(keys.connections()).isInvalidated, false, 'список подключений не тронут');

  bus.emit('issues.changed', { ids: ['5'], connectionId: 'c1' });
  await tick();
  assert.equal(calls.length, before, 'нет открытой копии issue — читать нечего');
  assert.deepEqual(stores.notify.get(), { checkedAt: 9, unseen: 2 }, '{ ids } счётчик не меняет');

  bus.emit('connections.changed', {});
  await tick();
  assert.deepEqual(renders, ['connections']);
  assert.equal(callsOf(calls, REQ.connectionsList).length, 1, 'нет наблюдателей — список лишь помечен stale');
  assert.equal(ctx.query.client.getQueryState(keys.connections()).isInvalidated, true);
});
