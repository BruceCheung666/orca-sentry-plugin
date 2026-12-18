import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Component, Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
// The translation catalogs are empty in the sources, so t() warns about keys.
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

// After the imports: transport.js computes hasOrca at load time, and the tab layout needs the window width (compact/drawer).
globalThis.window = { innerWidth: 1200 };

const ui = createStore({ refreshKeys: {} }, { name: 'ui' });
// What the worker replies to connections.list (the header's own request runs in parallel with the layout's read).
let connsReply = { connections: [], activeId: null };
const requests = [];
// The list and lookups are real kit queries against a stubbed transport; everything else gets an empty reply.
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
// List requests of a connection: the tail of the previous test's request (another connection) is not counted.
const listRequests = (connectionId = 'c1') =>
  requests.filter(([name, input]) => name === REQ.issuesList && input.connectionId === connectionId).length;
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
// The tab layout reading connections: the result lands in the kit cache, as with the real ctx.query.fetch.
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
// The connection list in the kit cache: the header takes it from there (currentConn); null means no connections.
const seedConns = (data) => {
  connsReply = data ?? { connections: [], activeId: null };
  query.client.setQueryData(keys.connections(), connsReply);
};
// Stub screen: a { Cls, props } description as views return it; log is the mount order.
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

test('showMain: screen description -> component in main after the reply; before the reply the slot is untouched, view gets call', async () => {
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
  assert.equal(main.current, old, 'before the reply: the previous screen, alive');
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

test('showMain: a displaced call sets no screen; null leaves the slot as is; a view error leaves the slot as is', async () => {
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
  assert.equal(slots.main.querySelector('.view').text, 'fresh', 'null: the screen does not change');
  await assert.rejects(
    showMain(main, ctx, async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(slots.main.querySelector('.view').text, 'fresh', 'view error: the previous screen stays in place');
});

test('Notice: a message with "Retry" and a "Back" bar; without them, only the message', () => {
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

test('Header: the refresh button follows ui.refreshKeys; no keys, no button; connections and "to list" follow the route', async () => {
  reset();
  seedConns(SELF);
  router.current = { name: 'issues', params: {} };
  const tools = () => h('span', { class: 'tool' });
  const header = new Header(ctx, { tools }).mount(slots.header);
  assert.equal(header.$('.refresh-btn'), null, 'a screen without keys: no button');
  assert.equal(header.$('.conn-label').text, 'Self');
  assert.ok(header.$('.tool'));
  assert.equal(header.$$('.icon-btn').length, 1, 'connections only');

  ui.set({ refreshKeys: { main: [['x']] } });
  assert.ok(header.$('.refresh-btn'), 'keys appeared: the header redrew');
  assert.equal(header.$$('.icon-btn').length, 2, 'refresh + connections');

  router.current = { name: 'connections', params: {} };
  ui.set({ refreshKeys: {} });
  assert.equal(header.$$('.icon-btn').length, 1, 'on connections: "to list"');
  seedConns(null);
  await tick();
  assert.equal(header.$$('.icon-btn').length, 0, 'no connection, no buttons: the header watches the list in the cache');
});

test('Header: the connections screen has no refresh button, even if the left list (tab) publishes its keys', () => {
  reset();
  seedConns(SELF);
  ui.set({ refreshKeys: { side: [['list']] } });
  router.current = { name: 'issues', params: {} };
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  assert.ok(header.$('.refresh-btn'), '"pick an issue" hint: the button refreshes the list');
  router.current = { name: 'connections', params: {} };
  header.redraw();
  assert.equal(header.$('.refresh-btn'), null, 'connections screen: no button');
  router.current = { name: 'issue', params: { id: '1' } };
  ui.set({ refreshKeys: { side: [['list']], main: [['card']] } });
  assert.ok(header.$('.refresh-btn'), 'card: a button');
});

test('Header: the worker version comes from the ping query (kit cache) and its updates; no reply, no version; redraw after destroy raises no errors', async () => {
  reset();
  const bare = new Header(ctx, { tools: () => null }).mount(slots.header);
  assert.equal(bare.$('.version'), null, 'no ping reply yet');
  bare.destroy();
  query.client.setQueryData(keys.ping(), { ok: true, version: '1.2.3' });
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  assert.equal(header.$('.version').text, 'v1.2.3');
  query.client.setQueryData(keys.ping(), { ok: true, version: '1.2.4' });
  await tick();
  assert.equal(header.$('.version').text, 'v1.2.4', 'the header is a query subscriber, not a one-off snapshot');
  header.destroy();
  assert.doesNotThrow(() => header.redraw());
});

test('TabLayout.mainView: screens.issue returned null: main shows the Notice hint "pick an issue" (list icon), selection cleared', async () => {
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

test('SidebarLayout: slots -> Outlets with names, the header is mounted in header, the screen in main', async () => {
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
  assert.equal(layout.header.$('.conn-label'), null, 'no connection before the screen');
  await layout.show(router.current);
  assert.equal(layout.outlets.main.current.slotName, 'main');
  assert.equal(slots.main.querySelector('.view').text, 'list');
  assert.deepEqual(log, ['mount list']);
  assert.equal(layout.header.$('.conn-label').text, 'Self', 'the header redrew after the view replied');
});

test('SidebarLayout: a stale show does not land over a new one and does not touch the header; both ready promises resolve', async () => {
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

test('SidebarLayout: until the view replies, main keeps the previous screen; the reply replaces it', async () => {
  reset();
  const gate = deferred();
  const screens = { issues: async () => view('A'), connections: () => gate.promise };
  const layout = new SidebarLayout(ctx, { doc, screens });
  await layout.show(router.current);
  const pending = layout.show({ name: 'connections', params: {} });
  assert.equal(slots.main.querySelector('.view').text, 'A', 'the old screen is visible, the slot is not empty');
  gate.resolve(view('B'));
  await pending;
  assert.deepEqual(
    slots.main.querySelectorAll('.view').map((n) => n.text),
    ['B'],
  );
});

test('SidebarLayout: the view threw: the previous screen stays in main', async () => {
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

test('SidebarLayout: fast A->B->C: A is visible until C replies, then only C; a late B changes nothing', async () => {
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

test('TabLayout: no connection: the left list is removed (no-side), the connections screen at full width, route connections', async () => {
  reset();
  const layout = new TabLayout(ctx, {
    doc,
    readConnections: async () => {
      throw new Error('no connection');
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
test('TabLayout: a connection exists: IssueList in side, no-side removed, the "pick an issue" hint on the right; a repeated show does not recreate the list', async () => {
  reset();
  doc.body.classList.add('no-side');
  connsReply = tabData; // the header's own request starts together with the layout and gets the same list
  const layout = new TabLayout(ctx, { doc, readConnections: async () => read(tabData) });
  await layout.show(router.current);
  await tick();
  assert.ok(!doc.body.classList.contains('no-side'));
  assert.ok(layout.outlets.side.current instanceof IssueList);
  assert.equal(layout.outlets.side.current.slotName, 'side');
  assert.equal(slots.side.querySelectorAll('.issue').length, 1, 'list rows in side');
  assert.equal(layout.sideConnId, 'c1');
  assert.ok(slots.main.querySelector('.view'), 'hint in main');
  assert.equal(layout.header.$('.conn-label').text, 'Self');
  assert.deepEqual(
    ui.get().refreshKeys.side,
    [[REQ.issuesList, { connectionId: 'c1' }]],
    'the header button follows the list',
  );
  const list = layout.outlets.side.current;
  await layout.show(router.current);
  await tick();
  assert.equal(layout.outlets.side.current, list, 'the list for the same connection is not recreated');
  assert.equal(listRequests(), 1, 'and not re-requested');
});

test('TabLayout: a connection change gives a new IssueList with reset filters and selection; the previous one stays until connections are read', async () => {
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
  assert.equal(
    layout.outlets.side.current,
    before,
    'before the connections.list reply the previous list stays in place',
  );
  gates[1].resolve(tabData);
  await second;
  const after = layout.outlets.side.current;
  assert.notEqual(after, before);
  assert.equal(after.props.connectionId, 'c2');
  assert.equal(layout.sideConnId, 'c2');
  assert.deepEqual(
    [ctx.stores.list.get().selectedId, ctx.stores.list.get().filters.query],
    [null, 'is:unresolved'],
    'another connection means another org: filters and selection reset',
  );
});

test('TabLayout: two fast shows: the stale one does not land over the new one and does not build a list', async () => {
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
  assert.equal(listRequests(), 1, 'only the current call built the list');
  assert.deepEqual(
    slots.main.querySelectorAll('.view').map((v) => v.text),
    ['connections'],
  );
});

test('SidebarLayout: the connections screen is ConnectionsScreen in main, header with a label and "to list"; the connection list is read once', async () => {
  reset();
  connsReply = { connections: [{ id: 'c1', name: 'Self', org: 'acme', url: 'https://s.example' }], activeId: 'c1' };
  router.current = { name: 'connections', params: {} };
  const layout = new SidebarLayout(ctx, { doc, screens: { connections: viewConnections } });
  await layout.show(router.current);
  await tick();
  assert.ok(layout.outlets.main.current instanceof ConnectionsScreen);
  assert.equal(layout.outlets.main.current.slotName, 'main');
  assert.equal(slots.main.querySelectorAll('.conn').length, 1);
  assert.equal(
    layout.header.$('.conn-label').text,
    'Self',
    'the header label comes from the same connections.list query',
  );
  assert.equal(layout.header.$$('.icon-btn').length, 2, 'open tab and "to list"; no refresh button on connections');
  assert.equal(
    requests.filter(([name]) => name === REQ.connectionsList).length,
    1,
    'the header, screen and layout share one request',
  );
});

test('TabLayout: no connections: ConnectionsScreen at full width (no-side) with an invitation; with a connection and route connections: screen on the right, list on the left', async () => {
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
  assert.ok(slots.main.querySelector('.empty'), 'an invitation to add a connection');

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
