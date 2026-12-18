import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Component, Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
// The translation catalogs in the sources are empty — t() warns about keys (and returns the key).
console.warn = () => {};

const { REQ } = await import('../panel/core/transport.js');
// REQ is empty in the source — the build injects the protocol; the tests do the same by hand.
Object.assign(REQ, REQUESTS);
const { cardRefreshKeys, cardState, keys, listState, notifyState, timeoutOf } = await import(
  '../panel/core/queries.js'
);
const { connState, currentConn } = await import('../panel/core/conn.js');
const { createRouter } = await import('../panel/core/router.js');
const { Header } = await import('../panel/layouts/header.js');
const { SidebarLayout } = await import('../panel/layouts/sidebar.js');
const { TabLayout } = await import('../panel/layouts/tab.js');
const { router: tabRouter } = await import('../panel/core/router.js');
const { IssueCard, viewIssue } = await import('../panel/views/issue.js');
const { IssueList } = await import('../panel/views/issues.js');
const { ConnectionsScreen } = await import('../panel/views/connections.js');
const { Notice } = await import('../panel/views/notice.js');
const { h } = await import('../panel/core/dom.js');

// A stub screen: a { Cls, props } description, as the views return it.
class Probe extends Component {
  render() {
    return h('div', { class: `view ${this.props.cls ?? ''}` }, this.props.text);
  }
}
const probe = (text, cls) => ({ Cls: Probe, props: { text, cls } });

globalThis.window = { innerWidth: 1200 };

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

const CONN = { id: 'c1', name: 'Self', url: 'https://sentry.example', org: 'acme' };
const issueOf = (id, extra = {}) => ({
  id,
  shortId: `WEB-${id}`,
  title: `Title ${id}`,
  status: 'unresolved',
  count: '5',
  userCount: 2,
  project: { slug: 'web' },
  category: 'error',
  ...extra,
});
const eventOf = (id, extra = {}) => ({
  eventID: id.repeat(32).slice(0, 32),
  title: 't',
  message: `message ${id}`,
  dateCreated: '2026-12-17T10:00:00Z',
  tags: [{ key: 'browser', value: 'Chrome' }],
  previousEventID: null,
  nextEventID: null,
  ...extra,
});
const statsOf = () => ({
  period: '24h',
  interval: '1h',
  events: [
    [1, 0],
    [2, 5],
  ],
  users: [
    [1, 0],
    [2, 2],
  ],
  totals: { events: 5, users: 2 },
});

// The list has a one-hour gcTime: garbage-collection timers would keep the test process alive, so the kits are shut down at the end of the file.
const kits = [];
after(() => {
  for (const kit of kits) {
    kit.destroy();
  }
});

/** ctx on a real kit with a stubbed transport: handlers[name](input, call number) → a response or throw. */
function setup(handlers) {
  const calls = [];
  const toasts = [];
  const request = async (name, input, timeoutMs) => {
    calls.push([name, input, timeoutMs]);
    const n = calls.filter((c) => c[0] === name).length;
    return handlers[name](input, n);
  };
  const query = createQueryKit({ request, timeoutOf, focus: false });
  kits.push(query);
  const ui = createStore({ refreshKeys: {} }, { name: 'ui' });
  const router = createRouter('issues');
  const ctx = Object.freeze({
    query,
    router,
    request,
    stores: {
      ui,
      // The card was opened from the list under connection c1 (openIssue remembers it).
      card: createStore({ ...cardState(), connectionId: 'c1' }, { name: 'card' }),
      list: createStore(listState(), { name: 'list' }),
      conn: createStore(connState(), { name: 'conn' }),
      notify: createStore(notifyState(), { name: 'notify' }),
    },
    overlays: { toast: (msg, kind) => toasts.push([msg, kind]) },
  });
  return { ctx, calls, toasts, ui, query };
}

const standard = (over = {}) => ({
  [REQ.connectionsList]: () => ({ connections: [CONN], activeId: 'c1' }),
  [REQ.issuesList]: () => ({ items: [issueOf('1'), issueOf('2')], next: null }),
  [REQ.projectsList]: () => [],
  [REQ.environmentsList]: () => [],
  [REQ.issuesGet]: ({ id }) => issueOf(id),
  [REQ.issuesEvent]: ({ eventId }) => eventOf(eventId === 'latest' ? 'a' : eventId[0], { eventID: eventId }),
  [REQ.issuesStats]: statsOf,
  [REQ.issuesTags]: () => ({
    tags: [{ key: 'browser', name: 'Browser', totalValues: 3, top: [{ value: 'Chrome', count: 3 }] }],
  }),
  ...over,
});

const props = (over = {}) => ({ connectionId: 'c1', issueId: '1', eventId: 'latest', conn: CONN, ...over });
const reset = () => {
  slots.main.replaceChildren();
  slots.header.replaceChildren();
};
const callsOf = (calls, name) => calls.filter((c) => c[0] === name);

test('queries: the key is the handler name plus the input without empty fields; the event prefix finds all events of an issue', () => {
  assert.deepEqual(keys.connections(), [REQ.connectionsList, {}]);
  assert.deepEqual(keys.issue('c1', '7'), [REQ.issuesGet, { connectionId: 'c1', id: '7' }]);
  assert.deepEqual(keys.event('c1', '7'), [REQ.issuesEvent, { connectionId: 'c1', id: '7', eventId: 'latest' }]);
  assert.deepEqual(keys.event('c1', '7', 'abc').at(1), { connectionId: 'c1', id: '7', eventId: 'abc' });
  assert.deepEqual(keys.eventsOf('c1', '7'), [REQ.issuesEvent, { connectionId: 'c1', id: '7' }]);
  assert.deepEqual(keys.stats('c1', '7'), [REQ.issuesStats, { connectionId: 'c1', issueId: '7' }], 'the graphs prefix');
  assert.deepEqual(keys.stats('c1', '7', '14d', null).at(1), { connectionId: 'c1', issueId: '7', statsPeriod: '14d' });
  assert.deepEqual(keys.stats('c1', '7', '14d', 'perf').at(1).issueCategory, 'perf');
  assert.deepEqual(keys.tags('c1', '7'), [REQ.issuesTags, { connectionId: 'c1', issueId: '7' }]);
  assert.equal(cardRefreshKeys('c1', '7').length, 4);
  assert.equal(timeoutOf(REQ.issuesGet), 40000);
  assert.equal(timeoutOf(REQ.issuesUpdate), 40000);
  assert.equal(timeoutOf(REQ.issuesStats), 20000);
  assert.equal(timeoutOf(REQ.connectionsList), undefined, 'the transport default');
});

test('IssueCard: issue/event/graph/tags requests with timeouts, refresh keys go to ui.refreshKeys of the main slot and are removed on destroy', async () => {
  reset();
  const { ctx, calls, ui } = setup(standard());
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props());
  assert.deepEqual(ui.get().refreshKeys, { main: cardRefreshKeys('c1', '1') });
  await tick();
  assert.deepEqual(callsOf(calls, REQ.issuesGet), [[REQ.issuesGet, { connectionId: 'c1', id: '1' }, 40000]]);
  assert.deepEqual(callsOf(calls, REQ.issuesEvent), [
    [REQ.issuesEvent, { connectionId: 'c1', id: '1', eventId: 'latest' }, 40000],
  ]);
  assert.deepEqual(callsOf(calls, REQ.issuesStats), [
    [REQ.issuesStats, { connectionId: 'c1', issueId: '1', statsPeriod: '24h' }, 20000],
  ]);
  assert.deepEqual(callsOf(calls, REQ.issuesTags), [[REQ.issuesTags, { connectionId: 'c1', issueId: '1' }, 20000]]);
  const view = main.current;
  assert.equal(view.$('.card-title').text, 'Title 1');
  assert.equal(view.$('.card-bar').text.includes('WEB-1'), true);
  assert.equal(view.$('.card-actions').querySelectorAll('.btn').length, 4, 'Resolve, Archive, Assign, Fix in worktree');
  assert.equal(view.$('.fix-btn').disabled, true, 'Fix in worktree stays off without a positive fix.check');
  assert.ok(view.$('.event-head'), 'the event header');
  assert.ok(view.$('.graph-total'), 'the graph');
  assert.ok(view.$('.tagdist-tag'), 'tags');
  main.clear();
  assert.deepEqual(ui.get().refreshKeys, { main: [] });
});

test('IssueCard: no response yet — a skeleton; a quick switch to another issue: the late response of the previous one does not reach the card and sits under its own cache key', async () => {
  reset();
  const gate = deferred();
  const { ctx, query } = setup(standard({ [REQ.issuesGet]: ({ id }) => (id === '1' ? gate.promise : issueOf(id)) }));
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props({ issueId: '1' }));
  assert.ok(main.current.$('.card-skel'), 'the header skeleton');
  main.show(IssueCard, ctx, props({ issueId: '2' }));
  await tick();
  assert.equal(main.current.$('.card-title').text, 'Title 2');
  gate.resolve(issueOf('1'));
  await tick();
  assert.equal(slots.main.querySelectorAll('.card-title').length, 1);
  assert.equal(main.current.$('.card-title').text, 'Title 2');
  assert.equal(
    query.get(keys.issue('c1', '1')).title,
    'Title 1',
    'the stale request response is in the cache under its own key',
  );
});

test('IssueCard: issue error — an error screen with "Retry", the retry re-reads; the graph and tags do not report the error', async () => {
  reset();
  const { ctx, calls } = setup(
    standard({
      [REQ.issuesGet]: ({ id }, n) => {
        if (n === 1) {
          throw fail('sentry_not_found', 'gone');
        }
        return issueOf(id);
      },
    }),
  );
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props());
  await tick();
  const view = main.current;
  assert.equal(view.$('.card-title'), null);
  assert.ok(view.$('.empty').text.includes('card.issueNotFound'), '404 — the "issue deleted" text');
  assert.equal(view.$('.graph-slot').querySelector('.sec'), null, 'the graph is hidden while the issue is in error');
  assert.equal(view.$('.tagdist-slot').querySelector('.sec'), null);
  view.$('.empty').querySelector('.btn').emit('click', {});
  await tick();
  assert.equal(callsOf(calls, REQ.issuesGet).length, 2);
  assert.equal(view.$('.card-title').text, 'Title 1');
  assert.ok(view.$('.graph-slot').querySelector('.sec'), 'after success the graph is visible');
});

test('IssueCard: event error — an error block instead of the event with a live header; "Retry" re-reads the event', async () => {
  reset();
  const { ctx, calls } = setup(
    standard({
      [REQ.issuesEvent]: ({ eventId }, n) => {
        if (n === 1) {
          throw fail('sentry_unavailable', 'down');
        }
        return eventOf('a', { eventID: eventId });
      },
    }),
  );
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props());
  await tick();
  const view = main.current;
  assert.equal(view.$('.card-title').text, 'Title 1');
  assert.ok(view.$('.empty'));
  assert.equal(view.$('.event-head'), null);
  view.$('.empty').querySelector('.btn').emit('click', {});
  await tick();
  assert.equal(callsOf(calls, REQ.issuesEvent).length, 2);
  assert.ok(view.$('.event-head'));
});

test('IssueCard: next event — the key changes, the previous one stays (loading), the route is updated, buttons are blocked until the response', async () => {
  reset();
  const next = 'b'.repeat(32);
  const gate = deferred();
  const { ctx, calls } = setup(
    standard({
      [REQ.issuesEvent]: ({ eventId }) =>
        eventId === next ? gate.promise : eventOf('a', { eventID: 'a'.repeat(32), nextEventID: next }),
    }),
  );
  ctx.router.go('issue/1?event=latest');
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props());
  await tick();
  const view = main.current;
  const navButtons = () => view.$('.event-nav').querySelectorAll('.icon-btn');
  assert.equal(navButtons().length, 4);
  // [oldest, prev, next, latest]: next is available, prev is not (previousEventID: null).
  assert.equal(navButtons()[2].attrs.disabled, undefined);
  assert.notEqual(navButtons()[1].attrs.disabled, undefined);
  navButtons()[2].emit('click', {});
  assert.equal(ctx.router.current.params.event, next);
  assert.ok(view.$('.card-event').cls.includes('loading'), 'the previous event is on screen, marked loading');
  assert.ok(view.$('.event-head'));
  assert.notEqual(navButtons()[2].attrs.disabled, undefined, 'while the request is in flight the buttons are blocked');
  gate.resolve(eventOf('b', { eventID: next }));
  await tick();
  assert.ok(!view.$('.card-event').cls.includes('loading'));
  assert.deepEqual(callsOf(calls, REQ.issuesEvent).at(-1)[1], { connectionId: 'c1', id: '1', eventId: next });
});

test('Header: the refresh button on the card is driven by ui.refreshKeys: it spins while requests are in flight, a click re-reads the active ones', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls, ui } = setup(
    standard({ [REQ.issuesGet]: ({ id }, n) => (n === 2 ? gate.promise : issueOf(id)) }),
  );
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  assert.equal(
    header.$('.refresh-btn'),
    null,
    'without a screen with keys and without a legacy refresh there is no button',
  );
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props());
  assert.ok(header.$('.refresh-btn'), 'the card published its keys — the button appeared');
  await tick();
  assert.ok(!header.$('.refresh-btn').cls.includes('spin'), 'everything is loaded — not spinning');
  header.$('.refresh-btn').emit('click', {});
  await tick();
  assert.equal(callsOf(calls, REQ.issuesGet).length, 2, 'the issue was re-read');
  assert.equal(callsOf(calls, REQ.issuesEvent).length, 2, 'the open event was re-read');
  assert.equal(callsOf(calls, REQ.issuesStats).length, 2);
  assert.equal(callsOf(calls, REQ.issuesTags).length, 2);
  assert.ok(header.$('.refresh-btn').cls.includes('spin'), 'the issue is still loading — spinning');
  gate.resolve(issueOf('1', { title: 'Fresh' }));
  await tick();
  assert.ok(!header.$('.refresh-btn').cls.includes('spin'));
  assert.equal(main.current.$('.card-title').text, 'Fresh');
  main.clear();
  assert.equal(header.$('.refresh-btn'), null, 'no card — the keys are removed, the button is gone');
  assert.deepEqual(ui.get().refreshKeys, { main: [] });
});

test('Header: the main slot keys take precedence over the others, without main — the union of the slots', () => {
  reset();
  const { ctx, ui } = setup(standard());
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  ui.set({ refreshKeys: { side: [[REQ.issuesList, {}]] } });
  assert.deepEqual(header.refreshPrefixes(), [[REQ.issuesList, {}]]);
  ui.set({ refreshKeys: { side: [[REQ.issuesList, {}]], main: [keys.issue('c1', '1')] } });
  assert.deepEqual(header.refreshPrefixes(), [keys.issue('c1', '1')]);
});

test('IssueCard: a collapsed section is written to the card store and survives a new card', async () => {
  reset();
  const { ctx } = setup(standard());
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props());
  await tick();
  const sec = main.current.$('.tagdist-slot').querySelector('.sec');
  sec.open = false;
  sec.emit('toggle', {});
  assert.deepEqual(ctx.stores.card.get().closed, ['tagdist']);
  main.show(IssueCard, ctx, props({ issueId: '2' }));
  await tick();
  assert.equal(
    main.current.$('.tagdist-slot').querySelector('.sec').attrs.open,
    undefined,
    'the section is collapsed in the new card too',
  );
});

test('viewIssue: the connection matched — the card description and currentConn; the connections.list request goes through the kit cache', async () => {
  reset();
  const { ctx, calls } = setup(standard());
  ctx.router.go('issue/1?event=abc');
  const out = await viewIssue(ctx);
  assert.equal(out.Cls, IssueCard);
  assert.deepEqual(out.props, { connectionId: 'c1', issueId: '1', eventId: 'abc', conn: CONN });
  assert.deepEqual(currentConn(ctx), CONN);
  assert.equal(callsOf(calls, REQ.connectionsList).length, 1);
  const again = await viewIssue(ctx, { connections: [CONN], activeId: 'c1' });
  assert.equal(again.props.issueId, '1');
  assert.equal(callsOf(calls, REQ.connectionsList).length, 1, 'the layout data (tab) is not requested again');
});

test('viewIssue: the card connection was switched or deleted — the route returns to the list (the list screen, not the card)', async () => {
  reset();
  const { ctx } = setup(standard());
  ctx.router.go('issue/1');
  ctx.stores.card.set({ connectionId: 'other' });
  const out = await viewIssue(ctx, { connections: [CONN], activeId: 'c1' });
  assert.equal(ctx.router.current.name, 'issues');
  assert.equal(out.Cls, IssueList, 'instead of the card — the list description');
  ctx.router.go('issue/1');
  ctx.stores.card.set({ connectionId: 'c1' });
  assert.equal(
    (await viewIssue(ctx, { connections: [], activeId: null })).Cls,
    ConnectionsScreen,
    'the connection was deleted',
  );
  assert.equal(ctx.router.current.name, 'connections', 'no connections — the connections screen (as for the list)');
});

test('viewIssue: connections.list error — a screen with "Back" and the error text', async () => {
  reset();
  const { ctx } = setup(standard({ [REQ.connectionsList]: () => Promise.reject(fail('network_error', 'нет связи')) }));
  ctx.router.go('issue/1');
  const failed = await viewIssue(ctx);
  assert.equal(failed.Cls, Notice);
  assert.equal(typeof failed.props.bar, 'function', 'a bar with the "Back" button');
  assert.ok(failed.props.text.includes('нет связи'));
});

test('SidebarLayout: the card — while the connection is being checked main keeps the previous screen; then IssueCard, a header with the refresh button', async () => {
  reset();
  const gate = deferred();
  const { ctx, ui } = setup(standard({ [REQ.connectionsList]: () => gate.promise }));
  const layout = new SidebarLayout(ctx, {
    doc,
    screens: { issues: async () => probe('list'), issue: viewIssue },
  });
  ctx.router.go('issues');
  await layout.show(ctx.router.current);
  assert.equal(slots.main.querySelector('.view').text, 'list');
  ctx.router.go('issue/1?event=latest');
  const pending = layout.show(ctx.router.current);
  await tick();
  assert.equal(
    slots.main.querySelector('.view').text,
    'list',
    'the previous screen is visible until connections.list responds',
  );
  gate.resolve({ connections: [CONN], activeId: 'c1' });
  await pending;
  assert.ok(layout.outlets.main.current instanceof IssueCard);
  assert.equal(layout.outlets.main.current.slotName, 'main');
  assert.deepEqual(ui.get().refreshKeys.main, cardRefreshKeys('c1', '1'));
  await tick();
  assert.ok(layout.header.$('.refresh-btn'));
  assert.equal(slots.main.querySelector('.card-title').text, 'Title 1');
});

test('SidebarLayout: quick transitions A (card) → B (list): the late connection-check response does not put the card on top', async () => {
  reset();
  const gate = deferred();
  const { ctx } = setup(standard({ [REQ.connectionsList]: () => gate.promise }));
  const layout = new SidebarLayout(ctx, {
    doc,
    screens: { issues: async () => probe('list'), issue: viewIssue },
  });
  ctx.router.go('issue/1?event=latest');
  const first = layout.show(ctx.router.current);
  ctx.router.go('issues');
  await layout.show(ctx.router.current);
  gate.resolve({ connections: [CONN], activeId: 'c1' });
  await first;
  assert.equal(layout.outlets.main.current.constructor.name, 'Probe');
  assert.equal(slots.main.querySelectorAll('.card-view').length, 0);
  assert.equal(slots.main.querySelector('.view').text, 'list');
});

test('SidebarLayout: leaving the card — until the new screen responds, main keeps the same card whole and live (graph, tags, buttons), then only the new one', async () => {
  reset();
  const gate = deferred();
  const { ctx } = setup(standard());
  const layout = new SidebarLayout(ctx, {
    doc,
    screens: { connections: () => gate.promise, issue: viewIssue },
  });
  ctx.router.go('issue/1?event=latest');
  await layout.show(ctx.router.current);
  await tick();
  assert.ok(layout.outlets.main.current instanceof IssueCard);
  ctx.router.go('connections');
  const pending = layout.show(ctx.router.current);
  const shown = slots.main.querySelector('.card-view');
  assert.ok(shown, 'the card stays on screen until the response');
  assert.equal(shown.querySelector('.card-title').text, 'Title 1');
  assert.ok(shown.querySelector('.graph-slot').querySelector('.sec'), 'the graph is not pulled out');
  assert.ok(shown.querySelector('.card-actions'), 'the action buttons are not pulled out');
  assert.equal(
    layout.outlets.main.current.destroyed,
    false,
    'the card is destroyed on replacement, not on the request',
  );
  gate.resolve(probe('connections', 'conns'));
  await pending;
  assert.equal(slots.main.querySelector('.card-view'), null);
  assert.equal(slots.main.querySelector('.conns').text, 'connections');
});

test('IssueCard: quick event transitions A→B→C before the response — the late B response does not override C', async () => {
  reset();
  const b = 'b'.repeat(32);
  const c = 'c'.repeat(32);
  const gates = { [b]: deferred(), [c]: deferred() };
  const { ctx, query } = setup(
    standard({
      [REQ.issuesEvent]: ({ eventId }) =>
        gates[eventId] ? gates[eventId].promise : eventOf('a', { eventID: 'a'.repeat(32) }),
    }),
  );
  ctx.router.go('issue/1?event=latest');
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props());
  await tick();
  const view = main.current;
  assert.equal(view.$('.event-message').text, 'message a');
  view.pickEvent(b);
  view.pickEvent(c);
  assert.equal(view.$('.event-message').text, 'message a', 'before the response — the previous event');
  gates[c].resolve(eventOf('c', { eventID: c }));
  await tick();
  assert.equal(view.$('.event-message').text, 'message c');
  gates[b].resolve(eventOf('b', { eventID: b }));
  await tick();
  assert.equal(view.$('.event-message').text, 'message c', 'the late B did not override C');
  assert.equal(ctx.router.current.params.event, c);
  assert.equal(
    query.get(keys.event('c1', '1', b)).message,
    'message b',
    'the B response is in the cache under its own key',
  );
});

test('TabLayout: the card — mainView returns a description, showMain mounts IssueCard; the list is on the left, no-side is cleared, screens.issue got ctx and the layout data', async () => {
  reset();
  const { ctx, calls } = setup(standard());
  const tabCtx = Object.freeze({ ...ctx, router: tabRouter });
  const data = { connections: [CONN], activeId: 'c1' };
  const seen = [];
  const gate = deferred();
  doc.body.classList.add('no-side');
  const layout = new TabLayout(tabCtx, {
    doc,
    readConnections: async () => data,
    screens: {
      issue: (c, d) => {
        seen.push([c === tabCtx, d]);
        return viewIssue(c, d);
      },
      connections: () => gate.promise,
    },
  });
  tabRouter.mount(() => layout.show(tabRouter.current));
  tabRouter.stack.length = 0;
  tabRouter.current = { name: 'issues', params: {} };
  await layout.showTarget({ connectionId: 'c1', issueId: '1' });
  await tick();
  assert.deepEqual(seen, [[true, data]], 'the layout passed ctx and its own connections.list data');
  assert.equal(
    callsOf(calls, REQ.connectionsList).length,
    1,
    'only the header has its own request (observer), the layout does not read',
  );
  assert.ok(layout.outlets.main.current instanceof IssueCard);
  assert.equal(layout.outlets.main.current.slotName, 'main');
  assert.equal(slots.main.querySelector('.card-title').text, 'Title 1');
  assert.ok(layout.outlets.side.current instanceof IssueList);
  assert.equal(layout.outlets.side.current.slotName, 'side');
  assert.equal(slots.side.querySelectorAll('.issue').length, 2, 'the list on the left — rows from issues.list');
  assert.ok(!doc.body.classList.contains('no-side'));
  assert.equal(ctx.stores.list.get().selectedId, '1', 'markSelected');
  assert.ok(
    slots.side.querySelector('.issue').classList.contains('selected'),
    'the row is marked by its own subscription',
  );
  assert.equal(slots.side.querySelectorAll('.selected').length, 1);
  assert.deepEqual(currentConn(ctx), CONN, 'the layout connection comes from the connections.list cache');
  assert.ok(!doc.body.classList.contains('drawer-open'));
  assert.equal(ctx.stores.card.get().connectionId, 'c1');
  assert.ok(layout.header.$('.refresh-btn'), 'the header: the card keys');

  tabRouter.go('connections');
  await tick();
  const pending = layout.show(tabRouter.current);
  const kept = slots.main.querySelector('.card-view');
  assert.ok(kept, 'until the new screen responds — the previous card, live');
  assert.equal(kept.querySelector('.card-title').text, 'Title 1');
  assert.ok(kept.querySelector('.card-actions'));
  gate.resolve(probe('connections', 'conns'));
  await pending;
  assert.equal(slots.main.querySelector('.card-view'), null);
  tabRouter.mount(() => {});
});
