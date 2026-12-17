import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
// Каталоги переводов в исходниках пустые — t() предупреждает о ключах.
console.warn = () => {};

const { Header } = await import('../panel/layouts/header.js');
const { LegacyView } = await import('../panel/layouts/legacy-view.js');
const { SidebarLayout } = await import('../panel/layouts/sidebar.js');
const { TabLayout } = await import('../panel/layouts/tab.js');
const { router } = await import('../panel/core/router.js');
const { state } = await import('../panel/core/state.js');
const { h } = await import('../panel/core/dom.js');

// После импортов: transport.js вычисляет hasOrca при загрузке, а раскладке таба нужна ширина окна (compact/drawer).
globalThis.window = { innerWidth: 1200 };

const ui = createStore({ refreshKeys: {} }, { name: 'ui' });
const query = createQueryKit({ request: async () => ({}), focus: false });
after(() => query.destroy());
const ctx = Object.freeze({ query, router, stores: { ui, card: createStore({ closed: [] }, { name: 'card' }) } });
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

test('Header: кнопка обновления — по refresh(), крутится по busy(), клик зовёт run; без refresh её нет', () => {
  reset();
  state.conn = { id: 'c1', name: 'Self' };
  router.current = { name: 'issues', params: {} };
  const runs = [];
  let refresh = { run: () => runs.push('run'), busy: () => true };
  const tools = () => h('span', { class: 'tool' });
  const header = new Header(ctx, { tools, refresh: () => refresh }).mount(slots.header);
  const button = () => header.$('.spin');
  assert.ok(button(), 'busy → spin');
  assert.equal(header.$('.conn-label').text, 'Self');
  assert.ok(header.$('.tool'));
  button().emit('click');
  assert.deepEqual(runs, ['run']);

  refresh = { run: () => {}, busy: () => false };
  header.redraw();
  assert.equal(header.$('.spin'), null);
  assert.equal(header.$$('.icon-btn').length, 2, 'обновить + подключения');

  refresh = null;
  header.redraw();
  assert.equal(header.$$('.icon-btn').length, 1, 'только подключения');

  router.current = { name: 'connections', params: {} };
  header.redraw();
  assert.equal(header.$$('.icon-btn').length, 1, 'на подключениях — «к списку»');
  state.conn = null;
  header.redraw();
  assert.equal(header.$$('.icon-btn').length, 0, 'без подключения кнопок нет');
});

test('Header: версия воркера и redraw после destroy — без ошибок', () => {
  reset();
  state.version = '1.2.3';
  const header = new Header(ctx, { tools: () => null, refresh: () => null }).mount(slots.header);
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
  slots.side.replaceChildren(h('div', { class: 'issues-view' }));
  await layout.show(router.current);
  assert.ok(doc.body.classList.contains('no-side'));
  assert.equal(layout.outlets.side.current, null);
  assert.equal(slots.side.children.length, 0);
  assert.equal(router.current.name, 'connections');
  assert.equal(slots.main.querySelector('.view').text, 'connections');
  assert.equal(layout.sideConnId, null);
});

const tabData = { connections: [{ id: 'c1', name: 'Self' }], activeId: 'c1' };
const listView = (log) => {
  const node = h('div', { class: 'view issues-view' }, 'list');
  node.onMount = () => log.push('mount list');
  return node;
};

test('TabLayout: подключение есть — список в side, no-side снят, справа подсказка «выберите issue»; повторный show список не пересоздаёт', async () => {
  reset();
  doc.body.classList.add('no-side');
  const log = [];
  const calls = [];
  const layout = new TabLayout(ctx, {
    doc,
    readConnections: async () => tabData,
    screens: {
      issues: async () => {
        calls.push('issues');
        state.conn = tabData.connections[0];
        return listView(log);
      },
    },
  });
  await layout.show(router.current);
  assert.ok(!doc.body.classList.contains('no-side'));
  assert.equal(slots.side.querySelector('.issues-view').text, 'list');
  assert.equal(layout.sideConnId, 'c1');
  assert.equal(layout.outlets.side.current.slotName, 'side');
  assert.ok(slots.main.querySelector('.view'), 'подсказка в main');
  assert.equal(layout.header.$('.conn-label').text, 'Self');
  assert.deepEqual(log, ['mount list']);
  await layout.show(router.current);
  assert.deepEqual(calls, ['issues'], 'список для того же подключения не перезагружается');
});

test('TabLayout: два быстрых show — устаревший не ложится поверх нового и не строит список', async () => {
  reset();
  const gates = [deferred(), deferred()];
  let n = 0;
  const calls = [];
  const layout = new TabLayout(ctx, {
    doc,
    readConnections: () => gates[n++].promise,
    screens: {
      issues: async () => {
        calls.push('issues');
        return listView([]);
      },
      connections: async () => view('connections'),
    },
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
  assert.deepEqual(calls, ['issues'], 'список построил только актуальный вызов');
  assert.deepEqual(
    slots.main.querySelectorAll('.view').map((v) => v.text),
    ['connections'],
  );
});
