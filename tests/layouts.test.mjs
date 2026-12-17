import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Component, Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
// Каталоги переводов в исходниках пустые — t() предупреждает о ключах.
console.warn = () => {};

const { REQ } = await import('../panel/core/transport.js');
Object.assign(REQ, REQUESTS);
const { Header } = await import('../panel/layouts/header.js');
const { SidebarLayout } = await import('../panel/layouts/sidebar.js');
const { TabLayout } = await import('../panel/layouts/tab.js');
const { cardState, keys, listState, notifyState } = await import('../panel/core/queries.js');
const { connState } = await import('../panel/core/conn.js');
const { router } = await import('../panel/core/router.js');
const { h } = await import('../panel/core/dom.js');
const { showMain } = await import('../panel/shell.js');
const { Notice } = await import('../panel/views/notice.js');
const { IssueList } = await import('../panel/views/issues.js');
const { ConnectionsScreen, viewConnections } = await import('../panel/views/connections.js');

// После импортов: transport.js вычисляет hasOrca при загрузке, а раскладке таба нужна ширина окна (compact/drawer).
globalThis.window = { innerWidth: 1200 };

const ui = createStore({ refreshKeys: {} }, { name: 'ui' });
// Что отвечает воркер на connections.list (собственный запрос шапки идёт параллельно чтению раскладки).
let connsReply = { connections: [], activeId: null };
const requests = [];
// Список и справочники — настоящие запросы kit к подменённому транспорту; прочее — пустой ответ.
const query = createQueryKit({
  request: async (name, input) => {
    requests.push([name, input]);
    if (name === REQ.connectionsList) {
      return connsReply;
    }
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
  stores: {
    ui,
    card: createStore(cardState(), { name: 'card' }),
    list: createStore(listState(), { name: 'list' }),
    conn: createStore(connState(), { name: 'conn' }),
    notify: createStore(notifyState(), { name: 'notify' }),
  },
  overlays: { toast: () => {} },
});
// Запросы списка подключения: хвост запроса предыдущего теста (другое подключение) в счёт не идёт.
const listRequests = (connectionId = 'c1') =>
  requests.filter(([name, input]) => name === REQ.issuesList && input.connectionId === connectionId).length;
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
// Чтение подключений раскладкой таба: результат ложится в кеш kit, как у настоящего ctx.query.fetch.
const read = (data) => {
  seedConns(data);
  return data;
};
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const SELF = { connections: [{ id: 'c1', name: 'Self' }], activeId: 'c1' };
// Список подключений в кеше kit — оттуда его берёт шапка (currentConn); null — подключений нет.
const seedConns = (data) => {
  connsReply = data ?? { connections: [], activeId: null };
  query.client.setQueryData(keys.connections(), connsReply);
};
// Экран-пустышка: описание { Cls, props }, как отдают вьюхи; log — порядок монтирования.
class Probe extends Component {
  render() {
    return h('div', { class: 'view' }, this.props.text);
  }

  mounted() {
    this.props.log?.push(`mount ${this.props.text}`);
  }
}
const view = (text, log) => ({ Cls: Probe, props: { text, log } });
const reset = () => {
  for (const el of Object.values(slots)) {
    el.replaceChildren();
    el.scrollTop = 0;
  }
  doc.body.cls = '';
  connsReply = { connections: [], activeId: null };
  ui.set({ refreshKeys: {} });
  ctx.stores.conn.set(connState(), 'test/reset', { replace: true });
  ctx.stores.list.set(listState(), 'test/reset', { replace: true });
  requests.length = 0;
  query.client.clear();
  router.current = { name: 'issues', params: {} };
};

test('showMain: описание экрана → компонент в main после ответа; до ответа слот не тронут, view получает call', async () => {
  reset();
  const log = [];
  const main = new Outlet(slots.main, 'main');
  const old = main.show(Probe, ctx, { text: 'old' });
  const gate = deferred();
  let given;
  const shown = showMain(main, ctx, (call) => {
    given = call;
    return gate.promise;
  });
  assert.equal(given.destroyed, false);
  assert.equal(main.current, old, 'до ответа — прежний экран, живой');
  assert.equal(old.destroyed, false);
  gate.resolve(view('next', log));
  await shown;
  assert.ok(old.destroyed);
  assert.equal(main.current.slotName, 'main');
  assert.deepEqual(
    slots.main.querySelectorAll('.view').map((n) => n.text),
    ['next'],
  );
  assert.deepEqual(log, ['mount next']);
});

test('showMain: вытесненный вызов не ставит экран; null — слот как есть; ошибка view — слот как есть', async () => {
  reset();
  const log = [];
  const main = new Outlet(slots.main, 'main');
  const gate = deferred();
  const stale = showMain(main, ctx, () => gate.promise);
  let staleCall;
  await showMain(main, ctx, (call) => {
    staleCall = call;
    return view('fresh', log);
  });
  assert.equal(staleCall.destroyed, false);
  gate.resolve(view('late', log));
  await stale;
  assert.deepEqual(log, ['mount fresh']);
  assert.equal(slots.main.querySelectorAll('.view').length, 1);

  await showMain(main, ctx, () => null);
  assert.equal(slots.main.querySelector('.view').text, 'fresh', 'null — экран не меняется');
  await assert.rejects(
    showMain(main, ctx, async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(slots.main.querySelector('.view').text, 'fresh', 'ошибка вьюхи — прежний экран на месте');
});

test('Notice: сообщение с «Повторить» и панелью «Назад»; без них — только сообщение', () => {
  reset();
  const main = new Outlet(slots.main, 'main');
  let retried = 0;
  const full = main.show(Notice, ctx, {
    title: 'T',
    text: 'E',
    retry: () => retried++,
    bar: () => [h('span', { class: 'bar-item' }, 'back')],
  });
  assert.equal(full.$('.empty-title').text, 'T');
  assert.ok(full.root.text.includes('E'));
  assert.equal(full.$('.bar-item').text, 'back');
  assert.ok(full.$('.card-bar'));
  full.$('.btn').emit('click');
  assert.equal(retried, 1);
  const bare = main.show(Notice, ctx, { icon: 'list', title: 'Hint', text: 'Pick' });
  assert.equal(bare.$('.btn'), null);
  assert.equal(bare.$('.card-bar'), null);
  assert.equal(bare.$('.empty-title').text, 'Hint');
});

test('Header: кнопка обновления — по ui.refreshKeys; без ключей её нет; подключения и «к списку» по маршруту', async () => {
  reset();
  seedConns(SELF);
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
  seedConns(null);
  await tick();
  assert.equal(header.$$('.icon-btn').length, 0, 'без подключения кнопок нет: шапка следит за списком в кеше');
});

test('Header: на экране подключений кнопки обновления нет, даже если список слева (таб) публикует свои ключи', () => {
  reset();
  seedConns(SELF);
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

test('Header: версия воркера — из запроса ping (кеш kit) и его обновлений; без ответа её нет; redraw после destroy — без ошибок', async () => {
  reset();
  const bare = new Header(ctx, { tools: () => null }).mount(slots.header);
  assert.equal(bare.$('.version'), null, 'ответа ping ещё нет');
  bare.destroy();
  query.client.setQueryData(keys.ping(), { ok: true, version: '1.2.3' });
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  assert.equal(header.$('.version').text, 'v1.2.3');
  query.client.setQueryData(keys.ping(), { ok: true, version: '1.2.4' });
  await tick();
  assert.equal(header.$('.version').text, 'v1.2.4', 'шапка — подписчик запроса, а не разовый снимок');
  header.destroy();
  assert.doesNotThrow(() => header.redraw());
});

test('TabLayout.mainView: screens.issue вернул null — в main подсказка Notice «выберите issue» (значок list), выбор снят', async () => {
  reset();
  connsReply = SELF;
  ctx.stores.list.set({ selectedId: '1' });
  router.current = { name: 'issue', params: { id: '1' } };
  ctx.stores.card.set({ connectionId: 'c1' });
  const layout = new TabLayout(ctx, {
    doc,
    readConnections: async () => read(SELF),
    screens: { issue: async () => null },
  });
  await layout.show();
  const hint = layout.outlets.main.current;
  assert.ok(hint instanceof Notice);
  assert.deepEqual(
    [hint.props.icon, hint.props.title, hint.props.text],
    ['list', 'tab.pickIssue', 'tab.pickIssueHint'],
  );
  assert.equal(ctx.stores.list.get().selectedId, null);
  assert.ok(slots.main.querySelector('.view'));
});

test('SidebarLayout: слоты → Outlet с именами, шапка смонтирована в header, экран — в main', async () => {
  reset();
  const log = [];
  const layout = new SidebarLayout(ctx, {
    doc,
    screens: {
      issues: async () => {
        seedConns(SELF);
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
test('TabLayout: подключение есть — IssueList в side, no-side снят, справа подсказка «выберите issue»; повторный show список не пересоздаёт', async () => {
  reset();
  doc.body.classList.add('no-side');
  connsReply = tabData; // собственный запрос шапки стартует вместе с раскладкой и получает тот же список
  const layout = new TabLayout(ctx, { doc, readConnections: async () => read(tabData) });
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
  const layout = new TabLayout(ctx, { doc, readConnections: () => gates[n++].promise.then(read) });
  const first = layout.show(router.current);
  gates[0].resolve(tabData);
  await first;
  await tick();
  const before = layout.outlets.side.current;
  ctx.stores.list.set({ selectedId: '1', filters: { ...ctx.stores.list.get().filters, query: 'level:fatal' } });
  ctx.stores.conn.set({ pinConn: true, pinnedId: 'c2' });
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
});

test('TabLayout: два быстрых show — устаревший не ложится поверх нового и не строит список', async () => {
  reset();
  const gates = [deferred(), deferred()];
  let n = 0;
  const layout = new TabLayout(ctx, {
    doc,
    readConnections: () => gates[n++].promise.then(read),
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

test('SidebarLayout: экран подключений — ConnectionsScreen в main, шапка с подписью и «к списку»; список подключений читается один раз', async () => {
  reset();
  connsReply = { connections: [{ id: 'c1', name: 'Self', org: 'acme', url: 'https://s.example' }], activeId: 'c1' };
  router.current = { name: 'connections', params: {} };
  const layout = new SidebarLayout(ctx, { doc, screens: { connections: viewConnections } });
  await layout.show(router.current);
  await tick();
  assert.ok(layout.outlets.main.current instanceof ConnectionsScreen);
  assert.equal(layout.outlets.main.current.slotName, 'main');
  assert.equal(slots.main.querySelectorAll('.conn').length, 1);
  assert.equal(layout.header.$('.conn-label').text, 'Self', 'подпись шапки — из того же запроса connections.list');
  assert.equal(
    layout.header.$$('.icon-btn').length,
    2,
    'открыть таб и «к списку»; кнопки обновления на подключениях нет',
  );
  assert.equal(
    requests.filter(([name]) => name === REQ.connectionsList).length,
    1,
    'шапка, экран и раскладка делят один запрос',
  );
});

test('TabLayout: без подключений — ConnectionsScreen во всю ширину (no-side) с приглашением; с подключением и маршрутом connections — экран справа, список слева', async () => {
  reset();
  const empty = { connections: [], activeId: null };
  const layout = new TabLayout(ctx, {
    doc,
    readConnections: async () => read(empty),
    screens: { connections: viewConnections },
  });
  await layout.show(router.current);
  await tick();
  assert.ok(doc.body.classList.contains('no-side'));
  assert.equal(router.current.name, 'connections');
  assert.ok(layout.outlets.main.current instanceof ConnectionsScreen);
  assert.ok(slots.main.querySelector('.empty'), 'приглашение добавить подключение');

  connsReply = tabData;
  const withConn = new TabLayout(ctx, {
    doc,
    readConnections: async () => read(tabData),
    screens: { connections: viewConnections },
  });
  router.current = { name: 'connections', params: {} };
  await withConn.show(router.current);
  await tick();
  assert.ok(!doc.body.classList.contains('no-side'));
  assert.ok(withConn.outlets.side.current instanceof IssueList);
  assert.ok(withConn.outlets.main.current instanceof ConnectionsScreen);
  assert.equal(slots.main.querySelectorAll('.conn').length, 2);
  assert.equal(slots.main.querySelectorAll('.conn').filter((c) => c.cls.includes('active')).length, 1);
});
