import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { FakeNode } from './helpers/fake-dom.mjs';
import { FakeEl, installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
// One-hour list gcTime: query-core garbage-collection timers must not keep the test process alive.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => {
  const timer = realSetTimeout(fn, ms, ...rest);
  if (ms > 1000) {
    timer.unref();
  }
  return timer;
};
// The translation catalogs in the sources are empty — t() warns about keys (and returns the key).
console.warn = () => {};
const toastsEl = new FakeEl('div');
doc.querySelector = (sel) => (sel === '#toasts' ? toastsEl : null);

const { REQ } = await import('../panel/core/transport.js');
Object.assign(REQ, REQUESTS);
const {
  DEFAULT_FILTERS,
  cardState,
  keys,
  linkSets,
  listItems,
  listState,
  mapListRows,
  notifyState,
  splitSkipped,
  timeoutOf,
} = await import('../panel/core/queries.js');
const { createRouter } = await import('../panel/core/router.js');
const { connState, currentConn } = await import('../panel/core/conn.js');
const { wireEvents } = await import('../panel/shell.js');
const { Header } = await import('../panel/layouts/header.js');
const { actionsFor, issueMenu } = await import('../panel/views/actions.js');
const { IssueList, viewIssues } = await import('../panel/views/issues.js');
const { Notice } = await import('../panel/views/notice.js');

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
  level: 'error',
  status: 'unresolved',
  substatus: 'ongoing',
  assignedTo: null,
  isBookmarked: false,
  hasSeen: false,
  count: 5,
  userCount: 2,
  project: { id: '7', slug: 'web' },
  ...extra,
});
const page = (ids, next = null, extra = {}) => ({ items: ids.map((id) => issueOf(id, extra)), next });

// Lists and kits are shut down at the end of the file (lists first).
const kits = [];
const views = [];
after(() => {
  for (const view of views) {
    view.destroy();
  }
  for (const kit of kits) {
    kit.destroy();
  }
});

/**
 * ctx on a real kit with a stubbed transport. handlers[name](input, call number of this name) → a response or throw/Promise.
 * Lookups by default are projects and environments; worker events go through bus.emit(name, payload).
 */
function setup(handlers = {}, kitOptions = {}) {
  const calls = [];
  const toasts = [];
  const listeners = new Map();
  const bus = {
    // window.orca.plugin.on may have no unsubscribe (ADR 0014 item 5) — as in Orca, we return undefined.
    on: (name, fn) => {
      listeners.set(name, [...(listeners.get(name) ?? []), fn]);
    },
    emit: (name, payload) => {
      for (const fn of listeners.get(name) ?? []) {
        fn(payload);
      }
    },
  };
  const all = {
    [REQ.issuesList]: () => page(['1', '2', '3']),
    [REQ.projectsList]: () => [{ id: '7', slug: 'web', name: 'Web' }],
    [REQ.environmentsList]: () => [{ id: '1', name: 'production' }],
    [REQ.skipsList]: () => ({ items: [] }),
    [REQ.linksList]: () => ({ items: [], current: null }),
    ...handlers,
  };
  const request = async (name, input, timeoutMs) => {
    calls.push([name, input, timeoutMs]);
    return all[name](input, calls.filter((c) => c[0] === name).length);
  };
  const query = createQueryKit({ request, timeoutOf, focus: false, on: bus.on, ...kitOptions });
  kits.push(query);
  const ctx = Object.freeze({
    query,
    request,
    router: createRouter('issues'),
    stores: {
      ui: createStore({ refreshKeys: {} }, { name: 'ui' }),
      card: createStore(cardState(), { name: 'card' }),
      list: createStore(listState(), { name: 'list' }),
      conn: createStore(connState(), { name: 'conn' }),
      notify: createStore(notifyState(), { name: 'notify' }),
    },
    overlays: { toast: (msg, kind) => toasts.push([msg, kind]) },
  });
  return { ctx, calls, toasts, query, bus };
}

// The panel's connection comes from the connections.list cache (currentConn): events and actions check connectionId against it.
const seedConns = (ctx) => ctx.query.client.setQueryData(keys.connections(), { connections: [CONN], activeId: 'c1' });

const reset = () => {
  slots.main.replaceChildren();
  slots.main.scrollTop = 0;
  slots.header.replaceChildren();
};
const show = (ctx, connectionId = 'c1', outlet = new Outlet(slots.main, 'main')) => {
  const view = outlet.show(IssueList, ctx, { connectionId });
  views.push(view);
  return view;
};
const listCalls = (calls) => calls.filter((c) => c[0] === REQ.issuesList);
const rowIds = (view) => view.$$('.issue').map((r) => r.attrs['data-id']);
const setFilters = (ctx, patch) =>
  ctx.stores.list.set((s) => ({ filters: { ...s.filters, ...patch } }), 'test/filters');

test('queries: the list key is the handler name plus the request input; the cursor is not in the key; the connection prefix finds all lists', () => {
  assert.deepEqual(keys.issues('c1', { ...DEFAULT_FILTERS, project: '7', environment: 'prod' }), [
    REQ.issuesList,
    {
      connectionId: 'c1',
      query: 'is:unresolved',
      project: ['7'],
      environment: ['prod'],
      statsPeriod: '24h',
      sort: 'date',
    },
  ]);
  const empty = keys.issues('c1', { ...DEFAULT_FILTERS, query: '' }).at(1);
  assert.equal(empty.query, '', 'an empty search is not "no field": the worker would substitute is:unresolved');
  assert.deepEqual([empty.project, empty.environment], [[], []]);
  assert.deepEqual(keys.issuesOf('c1'), [REQ.issuesList, { connectionId: 'c1' }]);
  assert.deepEqual(keys.projects('c1'), [REQ.projectsList, { connectionId: 'c1' }]);
  assert.deepEqual(keys.environments('c1'), [REQ.environmentsList, { connectionId: 'c1' }]);
  // The worker waits 30 s for the list and the new-issues poll: the panel keeps at least 5 s on top.
  assert.equal(timeoutOf(REQ.issuesList), 35000);
  assert.ok(timeoutOf(REQ.notifyCheck) >= 35000);
});

test('queries: listItems — an id at the page seam appears once; mapListRows does not touch rows that fn returned unchanged', () => {
  const a = issueOf('1');
  const b = issueOf('2');
  const data = {
    pages: [
      { items: [a, b], next: { cursor: 'x' } },
      { items: [b, issueOf('3')], next: null },
    ],
    pageParams: [undefined, 'x'],
  };
  assert.deepEqual(
    listItems(data).map((i) => i.id),
    ['1', '2', '3'],
  );
  const mapped = mapListRows(data, (row) => (row.id === '3' ? { ...row, status: 'resolved' } : row));
  assert.equal(mapped.pages[0].items[0], a, 'an unchanged row is the same object');
  assert.equal(mapped.pages[1].items[1].status, 'resolved');
  assert.equal(mapped.pageParams, data.pageParams);
  assert.equal(
    mapListRows(undefined, (r) => r),
    undefined,
  );
});

test('IssueList: a skeleton before the response, then rows; the request goes with the default filters and the list timeout; the header keys are published', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup({ [REQ.issuesList]: () => gate.promise });
  const view = show(ctx);
  assert.equal(view.slotName, 'main');
  assert.equal(view.$$('.issue-skel').length, 6, 'a skeleton before the response');
  assert.deepEqual(ctx.stores.ui.get().refreshKeys.main, [keys.issuesOf('c1')]);
  gate.resolve(page(['1', '2', '3']));
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.equal(view.$$('.issue-skel').length, 0);
  assert.equal(view.$('.more-row'), null, 'no next page — "More" is not shown');
  assert.deepEqual(listCalls(calls), [[REQ.issuesList, keys.issues('c1', DEFAULT_FILTERS).at(1), 35000]]);
  view.destroy();
  assert.deepEqual(ctx.stores.ui.get().refreshKeys.main, [], 'the keys are removed on leaving');
});

test('IssueList: lookups — select options from projects.list/environments.list; a lookup failure — a hint in title, the filter is not reset', async () => {
  reset();
  const { ctx } = setup({ [REQ.environmentsList]: () => Promise.reject(fail('network_error', 'down')) });
  ctx.stores.list.set({ connectionId: 'c1', filters: { ...DEFAULT_FILTERS, environment: 'staging' } });
  const view = show(ctx);
  await tick();
  const optionsOf = (key) => view.selects[key].children.map((o) => [o.attrs.value, o.text]);
  assert.deepEqual(optionsOf('project'), [
    ['', 'issues.allProjects'],
    ['7', 'web'],
  ]);
  assert.deepEqual(
    optionsOf('environment'),
    [
      ['', 'issues.allEnvironments'],
      ['staging', 'staging'],
    ],
    'a selected value that is not in the lookup stays an option',
  );
  assert.equal(view.selects.project.title, 'issues.lookupFailed', 'one lookup failure — a hint on both');
});

test('IssueList: a filter change — the previous list stays until the response; a late response of the previous key goes into its cache and is not shown', async () => {
  reset();
  const gates = { x: deferred(), y: deferred() };
  const { ctx, query } = setup({
    [REQ.issuesList]: ({ query: q }) => (gates[q] ? gates[q].promise : page(['1', '2'])),
  });
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2']);
  setFilters(ctx, { query: 'x' });
  setFilters(ctx, { query: 'y' });
  await tick();
  assert.deepEqual(
    rowIds(view),
    ['1', '2'],
    'before the response — the previous list (no skeleton and no empty screen)',
  );
  gates.y.resolve(page(['30', '31']));
  await tick();
  assert.deepEqual(rowIds(view), ['30', '31']);
  gates.x.resolve(page(['20']));
  await tick();
  assert.deepEqual(rowIds(view), ['30', '31'], 'the late x response did not override y');
  assert.deepEqual(
    listItems(query.get(keys.issues('c1', { ...DEFAULT_FILTERS, query: 'x' }))).map((i) => i.id),
    ['20'],
    'the x response is in the cache under its own key',
  );
});

test('IssueList: search — Enter applies at once and only once, the same query text is not sent; the project select changes the key', async () => {
  reset();
  const { ctx, calls } = setup();
  const view = show(ctx);
  await tick();
  const search = view.$('.search').children.at(-1);
  search.value = '  level:error ';
  search.emit('keydown', { key: 'Enter', preventDefault() {} });
  await tick();
  assert.equal(ctx.stores.list.get().filters.query, 'level:error', 'trimmed and written to the store');
  assert.equal(listCalls(calls).length, 2);
  search.emit('keydown', { key: 'Enter', preventDefault() {} });
  await tick();
  assert.equal(listCalls(calls).length, 2, 'the same search — no request');
  view.selects.project.value = '7';
  view.selects.project.emit('change');
  await tick();
  assert.deepEqual(listCalls(calls).at(-1)[1].project, ['7']);
  view.destroy();
});

test('IssueList: "More" — the next page by cursor is appended, an id at the seam is not duplicated, the button is blocked while the request is in flight', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup({
    [REQ.issuesList]: ({ cursor }) => (cursor ? gate.promise : page(['1', '2', '3'], { cursor: 'p2' })),
  });
  const view = show(ctx);
  await tick();
  const more = view.$('.more-row');
  assert.ok(more, 'there is a next page — "More"');
  more.children[0].emit('click');
  await tick();
  assert.equal(more.children[0].disabled, true, 'the button is unavailable while the request is in flight');
  more.children[0].emit('click');
  await tick();
  assert.equal(listCalls(calls).filter((c) => c[1].cursor).length, 1, 'a repeated click does not spawn requests');
  assert.deepEqual(listCalls(calls).at(-1)[1].cursor, 'p2');
  gate.resolve(page(['3', '4']));
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3', '4'], 'the page is appended, duplicate 3 appears once');
  assert.equal(view.$('.more-row'), null, 'no more pages');
});

test('IssueList: a "More" error — the list stays, one toast, the button is available again', async () => {
  reset();
  const { ctx, toasts } = setup({
    [REQ.issuesList]: ({ cursor }) => {
      if (cursor) {
        throw fail('sentry_unavailable', 'down');
      }
      return page(['1', '2'], { cursor: 'p2' });
    },
  });
  const view = show(ctx);
  await tick();
  view.$('.more-row').children[0].emit('click');
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2'], 'the previous rows are in place');
  assert.deepEqual(toasts, [['[sentry_unavailable] down', 'error']]);
  assert.equal(view.$('.more-row').children[0].disabled, false);
});

test('IssueList: a filter change during "More" — a page of the old key is not appended to the new list', async () => {
  reset();
  const more = deferred();
  const { ctx, query } = setup({
    [REQ.issuesList]: ({ cursor, query: q }) => {
      if (cursor) {
        return more.promise;
      }
      return q === 'next' ? page(['50']) : page(['1', '2'], { cursor: 'p2' });
    },
  });
  const view = show(ctx);
  await tick();
  view.$('.more-row').children[0].emit('click');
  await tick();
  setFilters(ctx, { query: 'next' });
  await tick();
  assert.deepEqual(rowIds(view), ['50']);
  more.resolve(page(['9']));
  await tick();
  assert.deepEqual(rowIds(view), ['50'], 'the "More" response of the previous key was not appended');
  assert.deepEqual(
    listItems(query.get(keys.issues('c1', DEFAULT_FILTERS))).map((i) => i.id),
    ['1', '2', '9'],
    'it went into the cache of the previous key',
  );
});

test('IssueList: first request error — an error screen with "Retry" (and a scopes hint on 403); the retry re-reads', async () => {
  reset();
  const { ctx, calls } = setup({
    [REQ.issuesList]: (_input, n) => {
      if (n === 1) {
        throw Object.assign(fail('sentry_forbidden', 'denied'), { status: 403 });
      }
      return page(['1']);
    },
  });
  const view = show(ctx);
  await tick();
  assert.equal(view.$$('.issue').length, 0);
  assert.ok(view.$('.empty').text.includes('[sentry_forbidden] denied'));
  assert.ok(view.$('.hint'), 'the scopes hint');
  view.$('.empty').querySelector('.btn').emit('click');
  await tick();
  assert.equal(listCalls(calls).length, 2);
  assert.deepEqual(rowIds(view), ['1']);
});

test('IssueList: a repeated request error with data — the old list stays, one toast (not on every redraw)', async () => {
  reset();
  const { ctx, toasts, query } = setup({
    [REQ.issuesList]: (_input, n) => {
      if (n > 1) {
        throw fail('sentry_unavailable', 'down');
      }
      return page(['1', '2']);
    },
  });
  const view = show(ctx);
  await tick();
  await ctx.query.refetch(keys.issuesOf('c1'));
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2'], 'the old list remained');
  assert.equal(view.$$('.empty').length, 0, 'no error screen');
  assert.equal(staleBar(view).hidden, true, 'not a timeout: the toast, not the stale bar');
  assert.deepEqual(toasts, [['[sentry_unavailable] down', 'error']]);
  query.set(keys.issuesOf('c1'), (old) => mapListRows(old, (r) => (r.id === '2' ? { ...r, hasSeen: true } : r)));
  await tick();
  assert.equal(toasts.length, 1, 'a cache edit does not repeat the toast');
});

const staleBar = (view) => view.$('.stale-bar');

test('IssueList: a background refresh timeout or network error with rows — the stale bar instead of a toast; the button re-reads and a success hides it', async () => {
  for (const code of ['timeout', 'network_error']) {
    reset();
    let down = false;
    const { ctx, toasts, calls } = setup({
      [REQ.issuesList]: () => {
        if (down) {
          throw fail(code, 'slow');
        }
        return page(['1', '2']);
      },
    });
    const view = show(ctx);
    await tick();
    assert.equal(staleBar(view).hidden, true, 'no bar while the list is fresh');
    down = true;
    await ctx.query.refetch(keys.issuesOf('c1'));
    await tick();
    assert.deepEqual(rowIds(view), ['1', '2'], `${code}: the rows stay`);
    assert.equal(staleBar(view).hidden, false, `${code}: the bar is shown`);
    assert.deepEqual(toasts, [], `${code}: no toast`);
    assert.equal(view.$$('.empty').length, 0, 'no error screen');
    down = false;
    const before = listCalls(calls).length;
    staleBar(view).children.at(-1).emit('click');
    await tick();
    assert.equal(listCalls(calls).length, before + 1, `${code}: the button re-requests the list`);
    assert.equal(staleBar(view).hidden, true, `${code}: a success hides the bar`);
    assert.deepEqual(toasts, []);
  }
});

test('IssueList: a "More" timeout stays a toast, and the stale bar does not appear on later redraws', async () => {
  reset();
  const { ctx, toasts, query } = setup({
    [REQ.issuesList]: ({ cursor }) => {
      if (cursor) {
        throw fail('timeout', 'slow');
      }
      return page(['1', '2'], { cursor: 'p2' });
    },
  });
  const view = show(ctx);
  await tick();
  view.$('.more-row').children[0].emit('click');
  await tick();
  assert.deepEqual(toasts, [['[timeout] slow', 'error']]);
  assert.equal(staleBar(view).hidden, true);
  query.set(keys.issuesOf('c1'), (old) => mapListRows(old, (r) => (r.id === '2' ? { ...r, hasSeen: true } : r)));
  await tick();
  assert.equal(staleBar(view).hidden, true, 'a redraw after the failed page does not turn it into a refresh error');
  assert.equal(toasts.length, 1);
});

test('IssueList: an empty list — a message; an empty response after a non-empty one replaces the rows', async () => {
  reset();
  const { ctx } = setup({ [REQ.issuesList]: ({ query: q }) => (q === 'none' ? page([]) : page(['1'])) });
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), ['1']);
  setFilters(ctx, { query: 'none' });
  await tick();
  assert.deepEqual(rowIds(view), []);
  assert.ok(view.$('.empty'), 'the "empty" message');
});

test('IssueList: an action on an issue changes only its own row — the other nodes stay the same (focus and selection are intact)', async () => {
  reset();
  const { ctx, query } = setup();
  const view = show(ctx);
  await tick();
  const before = view.$$('.issue');
  query.set(keys.issuesOf('c1'), (old) => mapListRows(old, (r) => (r.id === '2' ? { ...r, status: 'resolved' } : r)));
  await tick();
  const after = view.$$('.issue');
  assert.equal(after[0], before[0]);
  assert.equal(after[2], before[2]);
  assert.notEqual(after[1], before[1], 'the changed row is a new node in the same place');
  assert.equal(after[1].cls.includes('closed'), true, 'the resolved one is struck through');
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
});

test('IssueList: a row click — selectedId and scroll go to the list store, the issue route, the card connection; "Back" — the cache without a request, scroll and selection are restored', async () => {
  reset();
  const { ctx, calls } = setup();
  const view = show(ctx);
  await tick();
  slots.main.scrollTop = 240;
  view.$('.issue').emit('click');
  assert.equal(ctx.router.current.name, 'issue');
  assert.equal(ctx.router.current.params.id, '1');
  assert.equal(ctx.stores.card.get().connectionId, 'c1');
  assert.deepEqual([ctx.stores.list.get().selectedId, ctx.stores.list.get().scroll], ['1', 240]);
  assert.equal(view.$('.issue').classList.contains('selected'), true, 'the row is marked');
  assert.equal(view.$$('.selected').length, 1);

  view.destroy();
  slots.main.replaceChildren();
  slots.main.scrollTop = 0;
  ctx.router.back();
  const back = show(ctx);
  assert.deepEqual(rowIds(back), ['1', '2', '3'], 'the list comes from the cache at once, without a skeleton');
  assert.equal(slots.main.scrollTop, 240, 'the scroll is restored');
  assert.equal(back.$('.selected').attrs['data-id'], '1');
  await tick();
  assert.equal(listCalls(calls).length, 1, 'a fresh cache (staleTime) — no reload');
});

test('IssueList: leaving the list saves the slot scroll to the store (track on destroy)', async () => {
  reset();
  const { ctx } = setup();
  const view = show(ctx);
  await tick();
  slots.main.scrollTop = 77;
  view.destroy();
  assert.equal(ctx.stores.list.get().scroll, 77);
});

test('IssueList: another connection — filters, selection, scroll and the "N new" counter are reset; the same connection — preserved', async () => {
  reset();
  const { ctx } = setup();
  ctx.stores.list.set({ connectionId: 'c1', selectedId: '2', scroll: 50, filters: { ...DEFAULT_FILTERS, query: 'q' } });
  ctx.stores.notify.set({ unseen: 3 });
  show(ctx, 'c1').destroy();
  assert.deepEqual(
    [ctx.stores.list.get().selectedId, ctx.stores.list.get().filters.query, ctx.stores.notify.get().unseen],
    ['2', 'q', 3],
    'the same connection — as it was',
  );
  show(ctx, 'c2').destroy();
  const s = ctx.stores.list.get();
  assert.deepEqual(
    [s.connectionId, s.selectedId, s.scroll, s.filters.query, ctx.stores.notify.get().unseen],
    ['c2', null, 0, 'is:unresolved', 0],
  );
});

test('IssueList: connection race — the c1 and c2 responses in a different order, the current one is shown; the keys differ', async () => {
  reset();
  const gates = { c1: deferred(), c2: deferred() };
  const { ctx } = setup({ [REQ.issuesList]: ({ connectionId }) => gates[connectionId].promise });
  const outlet = new Outlet(slots.main, 'main');
  show(ctx, 'c1', outlet);
  const second = show(ctx, 'c2', outlet);
  gates.c2.resolve(page(['20']));
  await tick();
  gates.c1.resolve(page(['10']));
  await tick();
  assert.deepEqual(rowIds(second), ['20']);
  assert.deepEqual(ctx.stores.ui.get().refreshKeys.main, [keys.issuesOf('c2')]);
});

test('IssueList: the header button spins on list requests, a click re-reads the active list (refreshKeys)', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup({ [REQ.issuesList]: (_i, n) => (n === 1 ? page(['1']) : gate.promise) });
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  show(ctx);
  await tick();
  assert.ok(header.$('.refresh-btn'), 'the list keys → the button');
  assert.equal(header.$('.spin'), null);
  header.$('.refresh-btn').emit('click');
  await tick();
  assert.equal(listCalls(calls).length, 2, 'a click — a re-request');
  assert.ok(header.$('.spin'), 'while the request is in flight — spinning');
  gate.resolve(page(['1', '2']));
  await tick();
  assert.equal(header.$('.spin'), null);
});

test('IssueList: "N new" — a click re-requests the connection lists (invalidate), the counter is reset by a fresh load', async () => {
  reset();
  const { ctx, calls } = setup({
    [REQ.issuesList]: (_i, n) => page(n === 1 ? ['1'] : ['9', '1']),
  });
  ctx.stores.list.set({ connectionId: 'c1' }); // the same connection — the counter is not reset on mount
  ctx.stores.notify.set({ unseen: 2 });
  const view = show(ctx);
  const badge = view.$('.badge');
  assert.ok(badge, 'the "N new" badge is drawn by the bar');
  await tick();
  assert.equal(ctx.stores.notify.get().unseen, 0, 'the first list load accounted for "N new"');
  assert.equal(listCalls(calls).length, 1);
  badge.emit('click');
  await tick();
  assert.equal(listCalls(calls).length, 2, 'a badge click — a re-request of the active list');
  assert.deepEqual(rowIds(view), ['9', '1']);
});

test('IssueList: a fresh load with the list open also resets "N new"; showing the cache on mount does not', async () => {
  reset();
  const { ctx } = setup();
  ctx.stores.list.set({ connectionId: 'c1' });
  show(ctx);
  await tick();
  ctx.stores.notify.set({ unseen: 4 }); // came from the poller while the list is open
  await ctx.query.refetch(keys.issuesOf('c1'));
  await tick();
  assert.equal(ctx.stores.notify.get().unseen, 0);
  ctx.stores.notify.set({ unseen: 4 });
  show(ctx); // the cache is fresh (staleTime) — there is no newer data
  await tick();
  assert.equal(ctx.stores.notify.get().unseen, 4, 'the cache on mount does not reset "N new"');
});

test('issues.changed via kit.onEvent: foreign edits replace the action fields in list rows; own ids and busy ones are skipped', async () => {
  reset();
  const { ctx, calls, bus } = setup({
    [REQ.issuesGet]: ({ id }) => issueOf(id, { status: 'resolved', substatus: null, title: 'Not a list field' }),
    [REQ.issuesUpdate]: () => new Promise(() => {}),
  });
  seedConns(ctx);
  wireEvents(ctx);
  const view = show(ctx);
  await tick();
  bus.emit('issues.changed', { ids: ['2'], connectionId: 'c1' });
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 1);
  assert.equal(view.$$('.issue')[1].cls.includes('closed'), true, 'row 2 is updated');
  assert.equal(view.$$('.issue')[0].cls.includes('closed'), false);
  const listBefore = calls.filter((c) => c[0] === REQ.issuesList).length;
  bus.emit('issues.changed', { fresh: 2, checkedAt: 5 });
  bus.emit('issues.changed', { ids: ['3'], connectionId: 'other' });
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 1, 'the poller and a foreign connection — no read');
  assert.equal(
    calls.filter((c) => c[0] === REQ.issuesList).length,
    listBefore,
    'the poller does not re-request the list',
  );
  assert.deepEqual(ctx.stores.notify.get(), { checkedAt: 5, unseen: 2 }, '{ fresh } changes only the notify store');

  actionsFor(ctx).resolve(['3'], null, 'c1'); // hangs: the id is busy, and an event with it is skipped
  await tick();
  bus.emit('issues.changed', { ids: ['3'], connectionId: 'c1' });
  bus.emit('issues.changed', { ids: ['3'], connectionId: 'c1' });
  await tick();
  assert.equal(
    calls.filter((c) => c[0] === REQ.issuesGet).length,
    1,
    'while an action on the id is in flight — not read',
  );
});

test('viewIssues: the list description for a connection; no connections — the connections screen; a connections.list error — "Retry"', async () => {
  reset();
  const { ctx } = setup({ [REQ.connectionsList]: () => ({ connections: [CONN], activeId: 'c1' }) });
  const out = await viewIssues(ctx);
  assert.deepEqual([out.Cls, out.props], [IssueList, { connectionId: 'c1' }]);
  assert.deepEqual(currentConn(ctx), CONN);
  const fresh = await viewIssues(ctx, { connections: [CONN], activeId: 'c1' });
  assert.equal(fresh.props.connectionId, 'c1', 'the layout data (tab) is accepted as is');

  const broken = setup({ [REQ.connectionsList]: () => Promise.reject(fail('network_error', 'нет связи')) });
  const failed = await viewIssues(broken.ctx);
  assert.equal(failed.Cls, Notice);
  assert.ok(failed.props.text.includes('нет связи'));
  assert.equal(typeof failed.props.retry, 'function', '"Retry" redraws the route screen');
});

test('"N new": cache edits (an action, a rollback, issues.changed with and without rows) do not reset the counter; a real load does', async () => {
  reset();
  const { ctx, query, bus } = setup({
    [REQ.issuesGet]: ({ id }) => issueOf(id, { status: 'resolved', substatus: null }),
    [REQ.issuesUpdate]: ({ ids }) =>
      ids[0] === '3'
        ? Promise.reject(fail('sentry_unavailable', 'down'))
        : { updated: [issueOf('1', { status: 'resolved' })] },
  });
  seedConns(ctx);
  wireEvents(ctx);
  ctx.stores.list.set({ connectionId: 'c1' });
  show(ctx);
  await tick();
  const loadedAt = query.client.getQueryState(keys.issues('c1', DEFAULT_FILTERS)).dataUpdatedAt;
  ctx.stores.notify.set({ unseen: 3 });
  await actionsFor(ctx).resolve(['1'], null, 'c1'); // an optimistic edit and onSuccess
  await actionsFor(ctx).resolve(['3'], null, 'c1'); // an edit and a rollback
  bus.emit('issues.changed', { ids: ['2'], connectionId: 'c1' }); // a foreign row edit
  bus.emit('issues.changed', { ids: ['999'], connectionId: 'c1' }); // no copies — the cache is not touched
  await tick(40);
  assert.equal(ctx.stores.notify.get().unseen, 3, 'cache edits are not a list load');
  assert.equal(
    query.client.getQueryState(keys.issues('c1', DEFAULT_FILTERS)).dataUpdatedAt,
    loadedAt,
    'the list load time is preserved (the focus refresh does not count it as fresher)',
  );
  await ctx.query.refetch(keys.issuesOf('c1'));
  await tick();
  assert.equal(ctx.stores.notify.get().unseen, 0, 'a real load resets it');
});

test('IssueList: window focus and panel show — a fresh cache (< 15 s) is not re-requested, a stale one is, a hidden panel does not', async () => {
  reset();
  const win = new FakeNode('window');
  const page = Object.assign(new FakeNode('document'), { visibilityState: 'visible' });
  const { ctx, calls } = setup({}, { focus: { window: win, document: page } });
  show(ctx);
  await tick();
  assert.equal(listCalls(calls).length, 1);
  win.emit('focus');
  page.emit('visibilitychange');
  await tick();
  assert.equal(listCalls(calls).length, 1, 'the cache is fresh — no request');
  const realNow = Date.now;
  Date.now = () => realNow() + 20000;
  try {
    page.visibilityState = 'hidden';
    page.emit('visibilitychange');
    await tick();
    assert.equal(listCalls(calls).length, 1, 'the panel is hidden — no request');
    page.visibilityState = 'visible';
    page.emit('visibilitychange');
    await tick();
    assert.equal(listCalls(calls).length, 2, 'the cache is stale — the panel is shown, the list is re-requested');
    win.emit('focus');
    await tick();
    assert.equal(listCalls(calls).length, 2, 'just refreshed — no repeated request');
  } finally {
    Date.now = realNow;
  }
});

// --- Local Skip (ORC-53) ---

const FUTURE = () => Date.now() + 3_600_000;
const skipBar = (view) => view.$('.skip-bar');

test('splitSkipped: only active records hide rows; a record of an issue not in the list and an expired one count for nothing', () => {
  const rows = [{ id: '1' }, { id: '2' }, { id: '3' }];
  const skips = {
    items: [
      { id: '2', until: 2000 },
      { id: '9', until: 2000 },
      { id: '3', until: 1000 },
    ],
  };
  const { shown, skipped } = splitSkipped(rows, skips, 1500);
  assert.deepEqual(
    shown.map((r) => r.id),
    ['1', '3'],
    'the term of 3 is over',
  );
  assert.deepEqual(
    skipped.map((r) => r.id),
    ['2'],
    'the counter is only for rows of this list (9 is not there)',
  );
  assert.deepEqual(splitSkipped(rows, undefined, 0).shown, rows, 'no data — nothing is hidden');
  assert.equal(splitSkipped(rows, skips, 2500).skipped.length, 0, 'all terms are over');
});

test('IssueList: skipped issues are not in the list; the "N skipped · Show" bar shows them dimmed, a second click hides them again', async () => {
  reset();
  const { ctx, calls } = setup({ [REQ.skipsList]: () => ({ items: [{ id: '2', until: FUTURE() }] }) });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), ['1', '3']);
  assert.equal(skipBar(view).hidden, false);
  assert.equal(view.$('.skip-toggle').text, 'issues.skippedShow');
  assert.deepEqual(
    calls.filter((c) => c[0] === REQ.skipsList).map((c) => c[1]),
    [{ connectionId: 'c1' }],
  );
  view.$('.skip-toggle').emit('click', {});
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.equal(view.$('.skip-toggle').text, 'issues.skippedHide');
  assert.deepEqual(
    view.$$('.skipped').map((w) => w.querySelector('.issue').attrs['data-id']),
    ['2'],
    'only the skipped row is dimmed',
  );
  view.$('.skip-toggle').emit('click', {});
  await tick();
  assert.deepEqual(rowIds(view), ['1', '3']);
  assert.equal(view.$$('.skipped').length, 0);
});

test('IssueList: no skips — no bar; an expired record hides nothing', async () => {
  reset();
  const { ctx } = setup({ [REQ.skipsList]: () => ({ items: [{ id: '2', until: Date.now() - 1 }] }) });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.equal(skipBar(view).hidden, true);
});

test('IssueList: a failed skips request does not break the list — nothing is hidden, no error toast', async () => {
  reset();
  const { ctx, toasts } = setup({ [REQ.skipsList]: () => Promise.reject(fail('action_failed')) });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.deepEqual(toasts, []);
});

test('Skip from the menu action: skips.add goes to the worker, no issues.update (nothing is written to Sentry), the row disappears, the bar appears', async () => {
  reset();
  let stored = [];
  const { ctx, calls } = setup({
    [REQ.skipsList]: () => ({ items: stored }),
    [REQ.skipsAdd]: ({ id }) => {
      stored = [{ id, until: FUTURE() }];
      return { items: stored };
    },
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.equal(skipBar(view).hidden, true);
  await actionsFor(ctx).skip(['2'], null, 'c1');
  await tick();
  assert.deepEqual(
    calls.filter((c) => c[0] === REQ.skipsAdd).map((c) => c[1]),
    [{ connectionId: 'c1', id: '2' }],
  );
  assert.equal(calls.filter((c) => c[0] === REQ.issuesUpdate).length, 0);
  assert.deepEqual(rowIds(view), ['1', '3']);
  assert.equal(skipBar(view).hidden, false);
  assert.equal(listCalls(calls).length, 1, 'the list is not reloaded');
});

test('Skip: a worker error — an error toast, the list is unchanged; another connection — nothing is sent', async () => {
  reset();
  const { ctx, calls } = setup({ [REQ.skipsAdd]: () => Promise.reject(fail('action_failed', 'no storage')) });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  toastsEl.replaceChildren();
  await actionsFor(ctx).skip(['2'], null, 'c1');
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.equal(toastsEl.children.length, 1);
  await actionsFor(ctx).skip(['2'], null, 'other');
  assert.equal(calls.filter((c) => c[0] === REQ.skipsAdd).length, 1);
});

test('IssueList: the "Show" choice is reset together with the rest of the list state on another connection', async () => {
  reset();
  const { ctx } = setup({ [REQ.skipsList]: () => ({ items: [{ id: '2', until: FUTURE() }] }) });
  seedConns(ctx);
  show(ctx);
  ctx.stores.list.set({ showSkipped: true }, 'test');
  show(ctx, 'c2');
  assert.equal(ctx.stores.list.get().showSkipped, false);
});

const undoButton = () => toastsEl.querySelector('.toast-act');

test('Skip → Undo in the toast: skips.remove goes to the worker, the row is back in the list, the bar is gone; the Undo toast has no Undo', async () => {
  reset();
  toastsEl.replaceChildren();
  let stored = [];
  const { ctx, calls } = setup({
    [REQ.skipsList]: () => ({ items: stored }),
    [REQ.skipsAdd]: ({ id }) => {
      stored = [{ id, until: FUTURE() }];
      return { items: stored };
    },
    [REQ.skipsRemove]: () => {
      stored = [];
      return { items: stored };
    },
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  await actionsFor(ctx).skip(['2'], null, 'c1');
  await tick();
  assert.deepEqual(rowIds(view), ['1', '3']);
  undoButton().emit('click', { stopPropagation() {} });
  await tick();
  assert.deepEqual(
    calls.filter((c) => c[0] === REQ.skipsRemove).map((c) => c[1]),
    [{ connectionId: 'c1', id: '2' }],
  );
  assert.equal(calls.filter((c) => c[0] === REQ.issuesUpdate).length, 0, 'nothing goes to Sentry');
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.equal(skipBar(view).hidden, true);
  assert.equal(undoButton(), null);
});

test('Unskip action (the menu item of a shown skipped row): the record is removed, the row stops being dimmed', async () => {
  reset();
  toastsEl.replaceChildren();
  let stored = [{ id: '2', until: FUTURE() }];
  const { ctx, calls } = setup({
    [REQ.skipsList]: () => ({ items: stored }),
    [REQ.skipsRemove]: () => {
      stored = [];
      return { items: stored };
    },
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  view.$('.skip-toggle').emit('click', {});
  await tick();
  assert.equal(view.$$('.skipped').length, 1);
  await actionsFor(ctx).unskip(['2'], null, 'c1');
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.skipsRemove).length, 1);
  assert.equal(view.$$('.skipped').length, 0);
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
});

test('Skip Undo: a worker error — an error toast, the row stays hidden', async () => {
  reset();
  toastsEl.replaceChildren();
  let stored = [];
  const { ctx } = setup({
    [REQ.skipsList]: () => ({ items: stored }),
    [REQ.skipsAdd]: ({ id }) => {
      stored = [{ id, until: FUTURE() }];
      return { items: stored };
    },
    [REQ.skipsRemove]: () => Promise.reject(fail('action_failed', 'no storage')),
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  await actionsFor(ctx).skip(['2'], null, 'c1');
  await tick();
  undoButton().emit('click', { stopPropagation() {} });
  await tick();
  assert.deepEqual(rowIds(view), ['1', '3']);
  assert.equal(toastsEl.children.length, 1, 'only the error toast is left');
});

test('IssueList: every loaded row is skipped but there is a next page — no "empty" message, the bar and "More" stay; "More" brings the visible rows', async () => {
  reset();
  const skips = { items: ['1', '2'].map((id) => ({ id, until: FUTURE() })) };
  const { ctx } = setup({
    [REQ.skipsList]: () => skips,
    [REQ.issuesList]: ({ cursor }) => (cursor ? page(['3']) : page(['1', '2'], { cursor: 'p2' })),
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), []);
  assert.equal(view.$('.empty'), null, 'no message about the query');
  assert.equal(skipBar(view).hidden, false);
  assert.ok(view.$('.more-row'), '"More" is available');
  view.$('.more-row').children[0].emit('click');
  await tick();
  assert.deepEqual(rowIds(view), ['3']);
  assert.equal(skipBar(view).hidden, false);
});

test('IssueList: every row is skipped and there is no next page — the empty message and the "N skipped · Show" bar', async () => {
  reset();
  const skips = { items: ['1', '2', '3'].map((id) => ({ id, until: FUTURE() })) };
  const { ctx } = setup({ [REQ.skipsList]: () => skips });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), []);
  assert.ok(view.$('.empty'));
  assert.equal(skipBar(view).hidden, false);
});

// ---- ORC-48: issue ↔ workspace links ----
const WS = 'identity:wt2:local:11111111-1111-4111-8111-111111111111';
const OTHER_WS = 'identity:wt2:local:22222222-2222-4222-8222-222222222222';
const linkRec = (issueId, workspaceId = WS) => ({ issueId, shortId: `WEB-${issueId}`, workspaceId, createdAt: 1 });
const linkedWraps = (view) => view.$$('.linked').map((w) => w.querySelector('.issue').attrs['data-id']);
const chip = (view) => view.$('.filter-chip');

test('queries: the list key gets `ids` only in the Linked view and drops the search text; linkSets splits "any workspace" and "current"', () => {
  assert.deepEqual(keys.issues('c1', { ...DEFAULT_FILTERS, project: '7' }, ['2', '3']).at(1), {
    connectionId: 'c1',
    query: '',
    project: ['7'],
    environment: [],
    statsPeriod: '24h',
    sort: 'date',
    ids: ['2', '3'],
  });
  assert.equal('ids' in keys.issues('c1', DEFAULT_FILTERS).at(1), false);
  assert.deepEqual(keys.links('c1'), [REQ.linksList, { connectionId: 'c1' }]);
  const data = { items: [linkRec('3'), linkRec('2'), linkRec('2', OTHER_WS), linkRec('9', OTHER_WS)], current: WS };
  assert.deepEqual(linkSets(data), { any: ['2', '3', '9'], here: ['2', '3'] });
  assert.deepEqual(linkSets({ ...data, current: null }).here, [], 'an unresolved workspace links nothing "here"');
  assert.deepEqual(linkSets(undefined), { any: [], here: [] });
  assert.equal(listState().linkedOnly, false);
});

test('IssueList: rows linked to any workspace get the "linked" marker; links.list is asked once per connection', async () => {
  reset();
  const { ctx, calls } = setup({
    [REQ.linksList]: () => ({ items: [linkRec('2'), linkRec('3', OTHER_WS)], current: WS }),
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.deepEqual(linkedWraps(view), ['2', '3']);
  assert.equal(view.$$('.linked-badge').length, 3, 'the badge is in every row, CSS shows it by the wrapper class');
  assert.deepEqual(
    calls.filter((c) => c[0] === REQ.linksList).map((c) => c[1]),
    [{ connectionId: 'c1' }],
  );
});

test('IssueList: a failed links request does not break the list — no markers, no error toast', async () => {
  reset();
  const { ctx, toasts } = setup({ [REQ.linksList]: () => Promise.reject(fail('workspace_not_found')) });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.deepEqual(linkedWraps(view), []);
  assert.deepEqual(toasts, []);
});

test('Linked chip: the list is asked for exactly the issues linked to THIS workspace, without the search text; off — back to the filters', async () => {
  reset();
  const { ctx, calls } = setup({
    [REQ.linksList]: () => ({ items: [linkRec('2'), linkRec('3', OTHER_WS)], current: WS }),
    [REQ.issuesList]: (input) => page(input.ids ?? ['1', '2', '3']),
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.equal(chip(view).attrs['aria-pressed'], 'false');
  chip(view).emit('click', {});
  await tick();
  assert.equal(chip(view).attrs['aria-pressed'], 'true');
  assert.equal(view.search.disabled, true, 'the search text is not used in this mode');
  assert.deepEqual(listCalls(calls).at(-1)[1].ids, ['2']);
  assert.equal(listCalls(calls).at(-1)[1].query, '');
  assert.deepEqual(rowIds(view), ['2']);
  assert.deepEqual(linkedWraps(view), ['2']);
  chip(view).emit('click', {});
  await tick();
  assert.equal(chip(view).attrs['aria-pressed'], 'false');
  assert.equal(view.search.disabled, false);
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.equal(listCalls(calls)[0][1].ids, undefined, 'the normal key has no ids');
  assert.equal(listCalls(calls).length, 2, 'the normal list comes back from the cache, not from a new request');
});

test('Linked chip: nothing linked to this workspace — an empty message and no list request with an empty `ids`', async () => {
  reset();
  const { ctx, calls } = setup({
    [REQ.linksList]: () => ({ items: [linkRec('3', OTHER_WS)], current: WS }),
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  const before = listCalls(calls).length;
  chip(view).emit('click', {});
  await tick();
  assert.deepEqual(rowIds(view), []);
  assert.ok(view.$('.empty'));
  assert.ok(view.$('.empty-title').text.includes('links.emptyLinked'));
  assert.equal(listCalls(calls).length, before, 'no request: an empty id list would mean "everything"');
});

test('Linked chip: a link added while the mode is on refreshes the list; the last unlink empties it', async () => {
  reset();
  let items = [linkRec('2')];
  const { ctx, calls } = setup({
    [REQ.linksList]: () => ({ items, current: WS }),
    [REQ.linksAdd]: ({ issueId }) => {
      items = [...items, linkRec(issueId)];
      return { items, current: WS };
    },
    [REQ.linksRemove]: ({ issueId }) => {
      items = items.filter((r) => r.issueId !== issueId);
      return { items, current: WS };
    },
    [REQ.issuesList]: (input) => page(input.ids ?? ['1', '2', '3']),
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  chip(view).emit('click', {});
  await tick();
  assert.deepEqual(rowIds(view), ['2']);
  await actionsFor(ctx).link(['3'], 'WEB-3', 'c1');
  await tick();
  assert.deepEqual(listCalls(calls).at(-1)[1].ids, ['2', '3']);
  assert.deepEqual(rowIds(view), ['2', '3']);
  await actionsFor(ctx).unlink(['2'], null, 'c1');
  await actionsFor(ctx).unlink(['3'], null, 'c1');
  await tick();
  assert.deepEqual(rowIds(view), []);
  assert.ok(view.$('.empty'));
});

test('Linked chip: the links are not known yet — a skeleton; a links error — a message with "Retry" that re-reads the links', async () => {
  reset();
  const gate = deferred();
  const first = setup({ [REQ.linksList]: () => gate.promise });
  seedConns(first.ctx);
  first.ctx.stores.list.set({ connectionId: 'c1', linkedOnly: true }, 'test');
  const waiting = show(first.ctx);
  await tick();
  assert.equal(waiting.$$('.issue-skel').length, 6);
  gate.resolve({ items: [], current: WS });
  await tick();

  reset();
  let fails = true;
  const { ctx } = setup({
    [REQ.linksList]: () => (fails ? Promise.reject(fail('workspace_not_found', 'no ws')) : { items: [], current: WS }),
  });
  seedConns(ctx);
  ctx.stores.list.set({ connectionId: 'c1', linkedOnly: true }, 'test');
  const view = show(ctx);
  await tick();
  assert.ok(view.$('.empty-title').text.includes('links.loadFailed'));
  assert.deepEqual(rowIds(view), [], 'the unfiltered rows are not shown while the Linked view cannot be built');
  fails = false;
  view.listEl.querySelector('.btn').emit('click', {});
  await tick();
  assert.ok(view.$('.empty-title').text.includes('links.emptyLinked'));
});

test('Link / Unlink actions: links.add goes with the short id, the response feeds the cache, the row gets the marker; no issues.update (nothing goes to Sentry)', async () => {
  reset();
  toastsEl.replaceChildren();
  let items = [];
  const { ctx, calls } = setup({
    [REQ.linksList]: () => ({ items, current: WS }),
    [REQ.linksAdd]: () => {
      items = [linkRec('2')];
      return { items, current: WS };
    },
    [REQ.linksRemove]: () => {
      items = [];
      return { items, current: WS };
    },
  });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  assert.deepEqual(linkedWraps(view), []);
  await actionsFor(ctx).link(['2'], 'WEB-2', 'c1');
  await tick();
  assert.deepEqual(
    calls.filter((c) => c[0] === REQ.linksAdd).map((c) => c[1]),
    [{ connectionId: 'c1', issueId: '2', shortId: 'WEB-2' }],
  );
  assert.deepEqual(linkedWraps(view), ['2']);
  assert.equal(toastsEl.children.at(-1).querySelector('.grow').text, 'actions.done.linked');
  await actionsFor(ctx).unlink(['2'], null, 'c1');
  await tick();
  assert.deepEqual(
    calls.filter((c) => c[0] === REQ.linksRemove).map((c) => c[1]),
    [{ connectionId: 'c1', issueId: '2' }],
    'the worker unlinks the focused workspace: the panel names no workspace',
  );
  assert.deepEqual(linkedWraps(view), []);
  assert.equal(toastsEl.children.at(-1).querySelector('.grow').text, 'actions.done.unlinked');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesUpdate).length, 0);
});

test('Link: a worker error — an error toast and no marker; another connection — nothing is sent', async () => {
  reset();
  toastsEl.replaceChildren();
  const { ctx, calls } = setup({ [REQ.linksAdd]: () => Promise.reject(fail('workspace_remote', 'remote')) });
  seedConns(ctx);
  const view = show(ctx);
  await tick();
  await actionsFor(ctx).link(['2'], 'WEB-2', 'c1');
  assert.ok(toastsEl.children.at(-1).classList.contains('error'));
  assert.deepEqual(linkedWraps(view), []);
  await actionsFor(ctx).link(['2'], 'WEB-2', 'other');
  assert.equal(calls.filter((c) => c[0] === REQ.linksAdd).length, 1);
});

test('IssueList: the Linked choice is reset together with the rest of the list state on another connection', async () => {
  reset();
  const { ctx } = setup({ [REQ.linksList]: () => ({ items: [], current: WS }) });
  seedConns(ctx);
  show(ctx);
  ctx.stores.list.set({ linkedOnly: true }, 'test');
  show(ctx, 'c2');
  assert.equal(ctx.stores.list.get().linkedOnly, false);
});

test('Issue menu: "Link to current workspace" by default, "Unlink" for an issue linked to THIS workspace (a link to another one does not count)', async () => {
  reset();
  globalThis.Element = class {};
  globalThis.innerWidth = 1200;
  globalThis.innerHeight = 800;
  doc.querySelectorAll = () => [];
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};
  const labels = () => {
    const el = doc.body.children.filter((c) => c.cls.split(' ').includes('menu')).at(-1);
    return el.querySelectorAll('.grow').map((s) => s.text);
  };
  const open = (ctx, id) => issueMenu(ctx, { x: 1, y: 1 }, issueOf(id));
  const { ctx } = setup({
    [REQ.linksList]: () => ({ items: [linkRec('2'), linkRec('3', OTHER_WS)], current: WS }),
  });
  seedConns(ctx);
  show(ctx);
  await tick();
  await open(ctx, '1');
  assert.ok(labels().includes('links.link') && !labels().includes('links.unlink'));
  await open(ctx, '2');
  assert.ok(labels().includes('links.unlink') && !labels().includes('links.link'));
  await open(ctx, '3');
  assert.ok(labels().includes('links.link'), 'linked only elsewhere: it can be linked here too');
});

test('Issue menu: the links are re-read before the items are chosen — a workspace switched since the cache was filled gives the right Link / Unlink', async () => {
  reset();
  globalThis.Element = class {};
  globalThis.innerWidth = 1200;
  globalThis.innerHeight = 800;
  doc.querySelectorAll = () => [];
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};
  const labels = () => {
    const el = doc.body.children.filter((c) => c.cls.split(' ').includes('menu')).at(-1);
    return el.querySelectorAll('.grow').map((s) => s.text);
  };
  let focused = WS;
  const { ctx, calls } = setup({
    [REQ.linksList]: () => ({ items: [linkRec('2')], current: focused }),
  });
  seedConns(ctx);
  show(ctx);
  await tick();
  const before = calls.filter((c) => c[0] === REQ.linksList).length;
  focused = OTHER_WS; // the focus moved to another workspace while the panel sat idle (the cache is still fresh)
  await issueMenu(ctx, { x: 1, y: 1 }, issueOf('2'));
  assert.equal(calls.filter((c) => c[0] === REQ.linksList).length, before + 1, 'links.list is asked again on open');
  assert.ok(
    labels().includes('links.link') && !labels().includes('links.unlink'),
    'issue 2 is not linked HERE any more',
  );
});

test('Unlink / Link: when the worker says nothing changed, the toast says so and not "unlinked" / "linked"; the cache still gets the answer', async () => {
  reset();
  toastsEl.replaceChildren();
  const { ctx } = setup({
    [REQ.linksRemove]: () => ({ items: [], current: WS, removed: false }),
    [REQ.linksAdd]: () => ({ items: [linkRec('2')], current: WS, added: false }),
  });
  seedConns(ctx);
  show(ctx);
  await tick();
  const last = () => toastsEl.children.at(-1).querySelector('.grow').text;
  await actionsFor(ctx).unlink(['2'], null, 'c1');
  assert.equal(last(), 'actions.done.nothingToUnlink');
  assert.deepEqual(ctx.query.get(keys.links('c1')), { items: [], current: WS }, 'flags are not cached');
  await actionsFor(ctx).link(['2'], 'WEB-2', 'c1');
  assert.equal(last(), 'actions.done.alreadyLinked');
});
