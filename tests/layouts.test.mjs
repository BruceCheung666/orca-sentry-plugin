import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
// Каталоги переводов в исходниках пустые — t() предупреждает о ключах.
console.warn = () => {};
// notify-bar ищет #notify-bar по документу.
doc.querySelector = () => null;

const { REQ } = await import('../panel/core/transport.js');
Object.assign(REQ, REQUESTS);
const { Header } = await import('../panel/layouts/header.js');
const { LegacyView } = await import('../panel/layouts/legacy-view.js');
const { SidebarLayout } = await import('../panel/layouts/sidebar.js');
const { TabLayout } = await import('../panel/layouts/tab.js');
const { listState } = await import('../panel/core/queries.js');
const { router } = await import('../panel/core/router.js');
const { state } = await import('../panel/core/state.js');
const { h } = await import('../panel/core/dom.js');
const { IssueList } = await import('../panel/views/issues.js');

// После импортов: transport.js вычисляет hasOrca при загрузке, а раскладке таба нужна ширина окна (compact/drawer).
globalThis.window = { innerWidth: 1200 };

const ui = createStore({ refreshKeys: {} }, { name: 'ui' });
const requests = [];
// Список и справочники — настоящие запросы kit к подменённому транспорту; прочее — пустой ответ.
const query = createQueryKit({
  request: async (name, input) => {
    requests.push([name, input]);
    if (name === REQ.issuesList) {
      return { items: [{ id: '1', title: 'T', project: { slug: 'web' } }], next: null };
    }
    return name === REQ.projectsList || name === REQ.environmentsList ? [] : {};
  },
  focus: false,
});
after(() => query.destroy());
const ctx = Object.freeze({
  query,
  router,
  stores: { ui, card: createStore({ closed: [] }, { name: 'card' }), list: createStore(listState(), { name: 'list' }) },
  overlays: { toast: () => {} },
});
// Запросы списка подключения: хвост запроса предыдущего теста (другое подключение) в счёт не идёт.
const listRequests = (connectionId = 'c1') =>
  requests.filter(([name, input]) => name === REQ.issuesList && input.connectionId === connectionId).length;
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const view = (text, log = []) => {
  const node = h('div', { class: 'view' }, text);
  node.onMount = () => log.push(`mount ${text}`);
  return node;
};
const reset = () => {
  for (const el of Object.values(slots)) {
    el.replaceChildren();
    el.scrollTop = 0;
  }
  doc.body.cls = '';
  Object.assign(state, { conn: null, version: null, pinConn: false, pinnedId: null });
  ui.set({ refreshKeys: {} });
  ctx.stores.list.set(listState(), 'test/reset', { replace: true });
  requests.length = 0;
  query.client.clear();
  router.current = { name: 'issues', params: {} };
};

test('LegacyView: экран попадает в корень слота, onMount — после вставки; ready ждёт view', async () => {
  reset();
  const log = [];
  const gate = deferred();
  const slot = slots.main;
  const c = new LegacyView(ctx, { view: () => gate.promise }).mount(slot);
  assert.equal(slot.children[0], c.root, 'до ответа в слоте пустой корень');
  assert.equal(c.root.children.length, 0);
  const node = view('A', log);
  gate.resolve(node);
  await c.ready;
  assert.equal(c.root.children[0], node);
  assert.deepEqual(log, ['mount A']);
});

test('LegacyView: destroy до ответа view — узел выброшен, onMount не вызван (роль renderSeq/tabSeq)', async () => {
  reset();
  const log = [];
  const gate = deferred();
  const c = new LegacyView(ctx, { view: () => gate.promise }).mount(slots.main);
  c.destroy();
  gate.resolve(view('late', log));
  await c.ready;
  assert.deepEqual(log, []);
  assert.equal(slots.main.children.length, 0);
});

test('LegacyView: view получает компонент; keep лежит в корне до ответа, ответ заменяет его, ошибка view оставляет', async () => {
  reset();
  const old = view('old');
  let given;
  const gate = deferred();
  const c = new LegacyView(ctx, {
    view: (self) => {
      given = self;
      return gate.promise;
    },
    keep: [old],
  }).mount(slots.main);
  assert.equal(given, c);
  assert.deepEqual(c.root.children, [old], 'до ответа — старые узлы');
  const next = view('next');
  gate.resolve(next);
  await c.ready;
  assert.deepEqual(c.root.children, [next]);

  const kept = view('kept');
  const failing = new LegacyView(ctx, {
    view: async () => {
      throw new Error('boom');
    },
    keep: [kept],
  }).mount(slots.main);
  await assert.rejects(failing.ready, /boom/);
  assert.deepEqual(failing.root.children, [kept], 'ошибка вьюхи — прежний экран на месте');
});

test('Header: кнопка обновления — по ui.refreshKeys; без ключей её нет; подключения и «к списку» по маршруту', () => {
  reset();
  state.conn = { id: 'c1', name: 'Self' };
  router.current = { name: 'issues', params: {} };
  const tools = () => h('span', { class: 'tool' });
  const header = new Header(ctx, { tools }).mount(slots.header);
  assert.equal(header.$('.refresh-btn'), null, 'экран без ключей — без кнопки');
  assert.equal(header.$('.conn-label').text, 'Self');
  assert.ok(header.$('.tool'));
  assert.equal(header.$$('.icon-btn').length, 1, 'только подключения');

  ui.set({ refreshKeys: { main: [['x']] } });
  assert.ok(header.$('.refresh-btn'), 'ключи появились — шапка перерисовалась');
  assert.equal(header.$$('.icon-btn').length, 2, 'обновить + подключения');

  router.current = { name: 'connections', params: {} };
  ui.set({ refreshKeys: {} });
  assert.equal(header.$$('.icon-btn').length, 1, 'на подключениях — «к списку»');
  state.conn = null;
  header.redraw();
  assert.equal(header.$$('.icon-btn').length, 0, 'без подключения кнопок нет');
});

test('Header: на экране подключений кнопки обновления нет, даже если список слева (таб) публикует свои ключи', () => {
  reset();
  state.conn = { id: 'c1', name: 'Self' };
  ui.set({ refreshKeys: { side: [['list']] } });
  router.current = { name: 'issues', params: {} };
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  assert.ok(header.$('.refresh-btn'), 'подсказка «выберите issue» — кнопка обновляет список');
  router.current = { name: 'connections', params: {} };
  header.redraw();
  assert.equal(header.$('.refresh-btn'), null, 'экран подключений — без кнопки');
  router.current = { name: 'issue', params: { id: '1' } };
  ui.set({ refreshKeys: { side: [['list']], main: [['card']] } });
  assert.ok(header.$('.refresh-btn'), 'карточка — кнопка');
});

test('Header: версия воркера и redraw после destroy — без ошибок', () => {
  reset();
  state.version = '1.2.3';
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  assert.equal(header.$('.version').text, 'v1.2.3');
  header.destroy();
  assert.doesNotThrow(() => header.redraw());
});

test('SidebarLayout: слоты → Outlet с именами, шапка смонтирована в header, экран — в main', async () => {
  reset();
  const log = [];
  const layout = new SidebarLayout(ctx, {
    doc,
    screens: {
      issues: async () => {
        state.conn = { id: 'c1', name: 'Self' };
        return view('list', log);
      },
    },
  });
  assert.deepEqual(Object.keys(layout.outlets), ['header', 'banner', 'main']);
  assert.equal(layout.outlets.main.name, 'main');
  assert.ok(layout.header instanceof Header);
  assert.equal(layout.header.slotName, 'header');
  assert.equal(layout.header.$('.conn-label'), null, 'до экрана подключения нет');
  await layout.show(router.current);
  assert.equal(layout.outlets.main.current.slotName, 'main');
  assert.equal(slots.main.querySelector('.view').text, 'list');
  assert.deepEqual(log, ['mount list']);
  assert.equal(layout.header.$('.conn-label').text, 'Self', 'шапка перерисована после ответа вьюхи');
});

test('SidebarLayout: устаревший show не ложится поверх нового и не трогает шапку; оба ready резолвятся', async () => {
  reset();
  const log = [];
  const gates = { issues: deferred(), connections: deferred() };
  const layout = new SidebarLayout(ctx, {
    doc,
    screens: { issues: () => gates.issues.promise, connections: () => gates.connections.promise },
  });
  const redraws = [];
  layout.header.redraw = () => redraws.push(router.current.name);
  const first = layout.show({ name: 'issues', params: {} });
  router.current = { name: 'connections', params: {} };
  const second = layout.show(router.current);
  gates.connections.resolve(view('connections', log));
  await second;
  gates.issues.resolve(view('issues', log));
  await first;
  assert.deepEqual(log, ['mount connections']);
  assert.equal(slots.main.querySelectorAll('.view').length, 1);
  assert.equal(slots.main.querySelector('.view').text, 'connections');
  assert.deepEqual(redraws, ['connections']);
});

test('SidebarLayout: пока вьюха не ответила, в main прежний экран; ответ заменяет его', async () => {
  reset();
  const gate = deferred();
  const screens = { issues: async () => view('A'), connections: () => gate.promise };
  const layout = new SidebarLayout(ctx, { doc, screens });
  await layout.show(router.current);
  const pending = layout.show({ name: 'connections', params: {} });
  assert.equal(slots.main.querySelector('.view').text, 'A', 'старый экран виден, слот не пуст');
  gate.resolve(view('B'));
  await pending;
  assert.deepEqual(
    slots.main.querySelectorAll('.view').map((n) => n.text),
    ['B'],
  );
});

test('SidebarLayout: вьюха бросила — прежний экран остаётся в main', async () => {
  reset();
  const screens = {
    issues: async () => view('A'),
    connections: async () => {
      throw new Error('boom');
    },
  };
  const layout = new SidebarLayout(ctx, { doc, screens });
  await layout.show(router.current);
  await assert.rejects(layout.show({ name: 'connections', params: {} }), /boom/);
  assert.equal(slots.main.querySelector('.view').text, 'A');
});

test('SidebarLayout: быстрые A→B→C — до ответа C виден A, затем только C; поздний B ничего не меняет', async () => {
  reset();
  const log = [];
  const gates = { connections: deferred(), issue: deferred() };
  const screens = {
    issues: async () => view('A', log),
    connections: () => gates.connections.promise,
    issue: () => gates.issue.promise,
  };
  const layout = new SidebarLayout(ctx, { doc, screens });
  await layout.show(router.current);
  const b = layout.show({ name: 'connections', params: {} });
  const c = layout.show({ name: 'issue', params: { id: '1' } });
  assert.deepEqual(
    slots.main.querySelectorAll('.view').map((n) => n.text),
    ['A'],
  );
  gates.issue.resolve(view('C', log));
  await c;
  gates.connections.resolve(view('B', log));
  await b;
  assert.deepEqual(
    slots.main.querySelectorAll('.view').map((n) => n.text),
    ['C'],
  );
  assert.deepEqual(log, ['mount A', 'mount C']);
});

test('TabLayout: без подключения — список слева убран (no-side), экран подключений во всю ширину, маршрут connections', async () => {
  reset();
  const layout = new TabLayout(ctx, {
    doc,
    readConnections: async () => {
      throw new Error('нет связи');
    },
    screens: { connections: async () => view('connections') },
  });
  assert.deepEqual(Object.keys(layout.outlets), ['header', 'banner', 'main', 'side']);
  layout.outlets.side.show(IssueList, ctx, { connectionId: 'c1' });
  assert.ok(slots.side.querySelector('.issues-view'));
  await layout.show(router.current);
  assert.ok(doc.body.classList.contains('no-side'));
  assert.equal(layout.outlets.side.current, null);
  assert.equal(slots.side.children.length, 0);
  assert.equal(router.current.name, 'connections');
  assert.equal(slots.main.querySelector('.view').text, 'connections');
  assert.equal(layout.sideConnId, null);
});

const tabData = {
  connections: [
    { id: 'c1', name: 'Self' },
    { id: 'c2', name: 'Other' },
  ],
  activeId: 'c1',
};
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('TabLayout: подключение есть — IssueList в side, no-side снят, справа подсказка «выберите issue»; повторный show список не пересоздаёт', async () => {
  reset();
  doc.body.classList.add('no-side');
  const layout = new TabLayout(ctx, { doc, readConnections: async () => tabData });
  await layout.show(router.current);
  await tick();
  assert.ok(!doc.body.classList.contains('no-side'));
  assert.ok(layout.outlets.side.current instanceof IssueList);
  assert.equal(layout.outlets.side.current.slotName, 'side');
  assert.equal(slots.side.querySelectorAll('.issue').length, 1, 'строки списка в side');
  assert.equal(layout.sideConnId, 'c1');
  assert.ok(slots.main.querySelector('.view'), 'подсказка в main');
  assert.equal(layout.header.$('.conn-label').text, 'Self');
  assert.deepEqual(ui.get().refreshKeys.side, [[REQ.issuesList, { connectionId: 'c1' }]], 'кнопка шапки — по списку');
  const list = layout.outlets.side.current;
  await layout.show(router.current);
  await tick();
  assert.equal(layout.outlets.side.current, list, 'список для того же подключения не пересоздаётся');
  assert.equal(listRequests(), 1, 'и не перезапрашивается');
});

test('TabLayout: смена подключения — новый IssueList со сброшенными фильтрами и выбором; прежний остаётся, пока подключения не прочитаны', async () => {
  reset();
  const gates = [deferred(), deferred()];
  let n = 0;
  const layout = new TabLayout(ctx, { doc, readConnections: () => gates[n++].promise });
  const first = layout.show(router.current);
  gates[0].resolve(tabData);
  await first;
  await tick();
  const before = layout.outlets.side.current;
  ctx.stores.list.set({ selectedId: '1', filters: { ...ctx.stores.list.get().filters, query: 'level:fatal' } });
  state.pinConn = true;
  state.pinnedId = 'c2';
  const second = layout.show(router.current);
  await tick();
  assert.equal(layout.outlets.side.current, before, 'до ответа connections.list прежний список на месте');
  gates[1].resolve(tabData);
  await second;
  const after = layout.outlets.side.current;
  assert.notEqual(after, before);
  assert.equal(after.props.connectionId, 'c2');
  assert.equal(layout.sideConnId, 'c2');
  assert.deepEqual(
    [ctx.stores.list.get().selectedId, ctx.stores.list.get().filters.query],
    [null, 'is:unresolved'],
    'другое подключение — другая org: фильтры и выбор сброшены',
  );
  state.pinConn = false;
  state.pinnedId = null;
});

test('TabLayout: два быстрых show — устаревший не ложится поверх нового и не строит список', async () => {
  reset();
  const gates = [deferred(), deferred()];
  let n = 0;
  const layout = new TabLayout(ctx, {
    doc,
    readConnections: () => gates[n++].promise,
    screens: { connections: async () => view('connections') },
  });
  const first = layout.show(router.current);
  router.current = { name: 'connections', params: {} };
  const second = layout.show(router.current);
  gates[1].resolve(tabData);
  await second;
  const shown = slots.main.querySelectorAll('.view').map((v) => v.text);
  assert.deepEqual(shown, ['connections']);
  gates[0].resolve(tabData);
  await first;
  await tick();
  assert.equal(listRequests(), 1, 'список построил только актуальный вызов');
  assert.deepEqual(
    slots.main.querySelectorAll('.view').map((v) => v.text),
    ['connections'],
  );
});
