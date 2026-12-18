import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { FakeEl, installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
console.warn = () => {};
// Long toast timers must not keep the test process alive.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => {
  const timer = realSetTimeout(fn, ms, ...rest);
  if (ms > 1000) {
    timer.unref();
  }
  return timer;
};
const toastsEl = new FakeEl('div');
doc.querySelector = (sel) => (sel === '#toasts' ? toastsEl : null);
doc.querySelectorAll = () => [];

const { REQ } = await import('../panel/core/transport.js');
Object.assign(REQ, REQUESTS);
const { cardState, keys, listItems, listState, notifyState, timeoutOf } = await import('../panel/core/queries.js');
const { connState } = await import('../panel/core/conn.js');
const { createRouter } = await import('../panel/core/router.js');
const { actionsFor, refreshChanged } = await import('../panel/views/actions.js');
const { IssueCard } = await import('../panel/views/issue.js');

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
  substatus: 'ongoing',
  assignedTo: null,
  isBookmarked: false,
  hasSeen: false,
  count: '5',
  userCount: 2,
  project: { slug: 'web' },
  category: 'error',
  ...extra,
});

// Actions of the current test (the set is bound to the test's kit): setup installs it before the first call.
let actions;

function setup(handlers) {
  const calls = [];
  const request = async (name, input, timeoutMs) => {
    calls.push([name, input, timeoutMs]);
    return handlers[name](input, calls.filter((c) => c[0] === name).length);
  };
  const query = createQueryKit({ request, timeoutOf, focus: false });
  const ctx = Object.freeze({
    query,
    request,
    router: createRouter('issues'),
    stores: {
      ui: createStore({ refreshKeys: {} }, { name: 'ui' }),
      card: createStore({ ...cardState(), connectionId: 'c1' }, { name: 'card' }),
      list: createStore(listState(), { name: 'list' }),
      conn: createStore(connState(), { name: 'conn' }),
      notify: createStore(notifyState(), { name: 'notify' }),
    },
    overlays: { toast: () => {} },
  });
  // The panel's connection comes from the connections.list cache (currentConn): an action on another connection is not sent.
  query.client.setQueryData(keys.connections(), { connections: [CONN], activeId: 'c1' });
  actions = actionsFor(ctx);
  return { ctx, calls, query };
}

const LIST_KEY = keys.issues('c1', listState().filters);
/** The list in the cache: one page, as observeInfinite returns it ({ pages, pageParams }). */
const seedList = (query, rows) =>
  query.client.setQueryData(LIST_KEY, { pages: [{ items: rows, next: null }], pageParams: [undefined] });
const listRow = (query, id = '1') => listItems(query.get(LIST_KEY)).find((r) => r.id === id);

const base = (over = {}) => ({
  [REQ.issuesGet]: ({ id }) => issueOf(id),
  [REQ.issuesEvent]: () => ({ eventID: 'e'.repeat(32), title: 't', previousEventID: null, nextEventID: null }),
  [REQ.issuesStats]: () => ({ period: '24h', interval: '1h', events: [], users: [], totals: { events: 0, users: 0 } }),
  [REQ.issuesTags]: () => ({ tags: [] }),
  ...over,
});
const props = { connectionId: 'c1', issueId: '1', eventId: 'latest', conn: CONN };
const reset = () => {
  slots.main.replaceChildren();
  toastsEl.replaceChildren();
};
const changed = (ctx, ids, connectionId) => refreshChanged({ ids, connectionId }, ctx);
const updates = (calls) => calls.filter((c) => c[0] === REQ.issuesUpdate);
// The message is the `.grow` block; the "Undo" button text is not part of it.
const toastTexts = () => toastsEl.children.map((t) => t.querySelector('.grow').text);
const undoButton = () => toastsEl.querySelector('.toast-act');
const clickUndo = async () => {
  undoButton().emit('click', { stopPropagation() {} });
  await tick();
};
// "Fix in worktree" is not an issue action (ORC-49): its state comes from fix.check, tests/fix-panel.test.mjs covers it.
const buttons = (main) =>
  main.current
    .$('.card-actions')
    .querySelectorAll('.btn')
    .filter((b) => !b.classList.contains('fix-btn'));
const statusOf = (query, id = '1') => query.get(keys.issue('c1', id)).status;

test('issues.update from the card: optimistic in the cache → the Sentry response replaces it, the header is redrawn by its own subscription, timeout and input as before', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls, query } = setup(base({ [REQ.issuesUpdate]: () => gate.promise }));
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props);
  await tick();
  assert.equal(main.current.$('.badge').cls.includes('st-unresolved'), true);
  actions.resolve(['1'], null, 'c1');
  await tick();
  assert.equal(statusOf(query), 'resolved', 'optimistic');
  assert.equal(main.current.$('.badge').cls.includes('st-resolved'), true, 'the header is redrawn from the cache');
  assert.equal(buttons(main).length, 2, 'Unresolve + Assign');
  assert.ok(
    buttons(main).every((b) => b.disabled === true),
    'while the request is in flight the buttons are blocked (kit.mutating)',
  );
  assert.deepEqual(updates(calls), [
    [REQ.issuesUpdate, { connectionId: 'c1', ids: ['1'], patch: { status: 'resolved' } }, 40000],
  ]);
  gate.resolve({ updated: [issueOf('1', { status: 'resolved', substatus: null, title: 'From Sentry' })] });
  await tick();
  assert.equal(query.get(keys.issue('c1', '1')).title, 'From Sentry', 'the Sentry response is in the cache');
  assert.equal(main.current.$('.card-title').text, 'From Sentry');
  assert.ok(buttons(main).every((b) => b.disabled === false));
  assert.deepEqual(toastTexts(), ['actions.done.resolved']);
});

test('issues.update: a repeated action on the same issue while the first is in flight is not sent', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup(base({ [REQ.issuesUpdate]: () => gate.promise }));
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props);
  await tick();
  actions.resolve(['1'], null, 'c1');
  actions.unresolve(['1'], null, 'c1');
  actions.resolve(['1'], null, 'c1');
  await tick();
  assert.equal(updates(calls).length, 1);
  gate.resolve({ updated: [] });
  await tick();
});

test('issues.update: error — the cache rolls back to the snapshot, an error toast, buttons unblocked; the list row rolls back too', async () => {
  reset();
  const { ctx, query } = setup(base({ [REQ.issuesUpdate]: () => Promise.reject(fail('sentry_unavailable', 'down')) }));
  seedList(query, [issueOf('1'), issueOf('2')]);
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props);
  await tick();
  await actions.resolve(['1'], null, 'c1');
  await tick();
  assert.equal(statusOf(query), 'unresolved', 'the cache is rolled back');
  assert.equal(listRow(query).status, 'unresolved', 'the list row is rolled back');
  assert.equal(listRow(query).substatus, 'ongoing');
  assert.equal(main.current.$('.badge').cls.includes('st-unresolved'), true);
  assert.deepEqual(toastTexts(), ['[sentry_unavailable] down'], 'a toast with the error text');
  assert.ok(buttons(main).every((b) => b.disabled === false));
});

test('issues.update: optimistically edits the list row (before the response), the Sentry response replaces the action fields; other rows are untouched', async () => {
  reset();
  const gate = deferred();
  const { query } = setup(base({ [REQ.issuesUpdate]: () => gate.promise }));
  seedList(query, [issueOf('1'), issueOf('2')]);
  const other = listRow(query, '2');
  const run = actions.assign(['1'], { type: 'user', id: '9', name: 'Ann' }, 'c1');
  await tick();
  assert.deepEqual(listRow(query).assignedTo, { type: 'user', id: '9', name: 'Ann' }, 'optimistic');
  assert.equal(listRow(query, '2'), other, 'an unedited row is the same object (identity for the list diff)');
  gate.resolve({
    updated: [issueOf('1', { assignedTo: { type: 'user', id: '9', name: 'Ann B.' }, title: 'Not a list field' })],
  });
  await run;
  assert.equal(listRow(query).assignedTo.name, 'Ann B.', 'the Sentry response is in the row');
  assert.equal(listRow(query).title, 'Title 1', 'fields outside ACTION_FIELDS are not taken from the response');
});

test('issues.update: 403 — a toast with a hint about event:write', async () => {
  reset();
  const { ctx } = setup(base({ [REQ.issuesUpdate]: () => Promise.reject(fail('sentry_forbidden', 'no')) }));
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props);
  await tick();
  await actions.resolve(['1'], null, 'c1');
  assert.ok(toastTexts()[0].startsWith('[sentry_forbidden] no. '), 'the error text and the scopes hint');
});

test('issues.update: timeout — no rollback, the actual state is re-read from Sentry and put into the cache', async () => {
  reset();
  let reads = 0;
  const { ctx, calls, query } = setup(
    base({
      [REQ.issuesUpdate]: () => Promise.reject(fail('timeout', 'timed out')),
      [REQ.issuesGet]: ({ id }) => {
        reads++;
        return reads === 1 ? issueOf(id) : issueOf(id, { status: 'resolved', substatus: null });
      },
    }),
  );
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props);
  await tick();
  await actions.resolve(['1'], null, 'c1');
  await tick();
  assert.equal(statusOf(query), 'resolved', 'the PUT reached Sentry — the state comes from the re-read');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2);
  assert.deepEqual(toastTexts(), ['actions.timeoutRechecked']);
  assert.equal(main.current.$('.badge').cls.includes('st-resolved'), true);
});

test('issues.update: an action from a list row changes both the row and the open card (cache)', async () => {
  reset();
  const { ctx, query } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  seedList(query, [issueOf('1')]);
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props);
  await tick();
  await actions.archiveUntilEscalating(['1'], null, 'c1');
  assert.equal(listRow(query).status, 'ignored');
  assert.equal(statusOf(query), 'ignored');
});

test('issues.update: another connection (switched while the menu was open) — nothing is sent', async () => {
  reset();
  const { ctx, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  new Outlet(slots.main, 'main').show(IssueCard, ctx, props);
  await tick();
  ctx.query.client.setQueryData(keys.connections(), { connections: [CONN, { ...CONN, id: 'c2' }], activeId: 'c2' });
  await actions.resolve(['1'], null, 'c1');
  assert.equal(updates(calls).length, 0);
});

test('issues.changed from another panel: the affected open issue is re-read and updates the card; own ids and foreign ones without a copy are not', async () => {
  reset();
  let reads = 0;
  const { ctx, calls } = setup(
    base({
      [REQ.issuesGet]: ({ id }) => {
        reads++;
        return reads === 1 ? issueOf(id) : issueOf(id, { title: 'Changed elsewhere' });
      },
    }),
  );
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, { ...props, issueId: '7' });
  await tick();
  await changed(ctx, ['7', '999'], 'c1');
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'foreign 999 without a copy was not read');
  assert.equal(main.current.$('.card-title').text, 'Changed elsewhere');
  await changed(ctx, ['7'], 'other-conn');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'an event of another connection is ignored');
  await refreshChanged({ fresh: 3, checkedAt: 1 }, ctx);
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'a poller { fresh } event is not ours');
});

test('issues.changed: a list row without an open card is re-read and gets the action fields; the other row fields stay', async () => {
  reset();
  const { ctx, calls, query } = setup(
    base({ [REQ.issuesGet]: ({ id }) => issueOf(id, { status: 'resolved', substatus: null, title: 'Fresh title' }) }),
  );
  seedList(query, [issueOf('5', { level: 'error' }), issueOf('6')]);
  await changed(ctx, ['5', '999'], 'c1');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 1, 'only the row that is in the list');
  assert.equal(listRow(query, '5').status, 'resolved');
  assert.equal(listRow(query, '5').level, 'error', 'the row level is not overwritten (it is absent from issues.get)');
  assert.equal(listRow(query, '5').title, 'Title 5', 'not an action field — taken from the row');
});

test('issues.update: timeout — the card buttons are unblocked after the re-read: the data matched the optimistic ones', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup(
    base({
      [REQ.issuesUpdate]: () => Promise.reject(fail('timeout', 'timed out')),
      [REQ.issuesGet]: ({ id }, n) => (n === 1 ? issueOf(id) : gate.promise),
    }),
  );
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, { ...props, issueId: '21' });
  await tick();
  const run = actions.resolve(['21'], null, 'c1');
  await tick();
  assert.ok(
    buttons(main).every((b) => b.disabled === true),
    'while the re-read is in flight — blocked',
  );
  gate.resolve(issueOf('21', { status: 'resolved', substatus: null }));
  await run;
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2);
  assert.ok(buttons(main).length > 0);
  assert.ok(
    buttons(main).every((b) => b.disabled === false),
    'after the re-read — available',
  );
});

test('issues.update: timeout and a failed re-read — the card buttons are unblocked anyway', async () => {
  reset();
  const { ctx } = setup(
    base({
      [REQ.issuesUpdate]: () => Promise.reject(fail('timeout', 'timed out')),
      [REQ.issuesGet]: ({ id }, n) => {
        if (n > 1) {
          throw fail('network_error', 'down');
        }
        return issueOf(id);
      },
    }),
  );
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, { ...props, issueId: '22' });
  await tick();
  await actions.resolve(['22'], null, 'c1');
  await tick();
  assert.ok(buttons(main).length > 0);
  assert.ok(
    buttons(main).every((b) => b.disabled === false),
    'the re-read failed — the buttons are not dead',
  );
});

test('re-read after a timeout and issues.changed — no retries (retry: false): a network failure is read once', async () => {
  reset();
  const { ctx, calls } = setup(
    base({
      [REQ.issuesUpdate]: () => Promise.reject(fail('timeout', 'timed out')),
      [REQ.issuesGet]: ({ id }, n) => {
        if (n > 1) {
          throw fail('network_error', 'down');
        }
        return issueOf(id);
      },
    }),
  );
  // The global kit policy would retry network_error: it is enabled in the client settings.
  const defaults = ctx.query.client.getDefaultOptions();
  ctx.query.client.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retry: 1, retryDelay: 0 } });
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, { ...props, issueId: '23' });
  await tick();
  await actions.resolve(['23'], null, 'c1');
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'a single re-read without a retry');
});

test('issues.changed: busy ids (own action in flight) are not re-read', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup(base({ [REQ.issuesUpdate]: () => gate.promise }));
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, { ...props, issueId: '31' });
  await tick();
  const run = actions.resolve(['31'], null, 'c1');
  await tick();
  await changed(ctx, ['31'], 'c1'); // clears the "own event" mark
  await changed(ctx, ['31'], 'c1');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 1, 'while the action is in flight — no read');
  gate.resolve({ updated: [] });
  await run;
  await tick();
  await changed(ctx, ['31'], 'c1');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'after the action — read');
});

// --- Undo (ORC-53): the toast of a successful action carries "Undo"; the inverse comes from the cache read before the action ---

/** Seeds the card cache with an issue and returns the PUT handler that answers with the patched fields. */
const seedCard = (query, id, extra) => query.client.setQueryData(keys.issue('c1', id), issueOf(id, extra));
const echo = (id, extra) => () => ({ updated: [issueOf(id, extra)] });
const patchesOf = (calls) => updates(calls).map((c) => c[1].patch);

for (const [name, run, seed, after] of [
  ['Resolve', (a, id) => a.resolve([id], null, 'c1'), {}, { status: 'resolved', substatus: null }],
  [
    'Resolve in next release',
    (a, id) => a.resolveNextRelease([id], null, 'c1'),
    {},
    { status: 'resolved', substatus: null },
  ],
  [
    'Archive until escalating',
    (a, id) => a.archiveUntilEscalating([id], null, 'c1'),
    {},
    { status: 'ignored', substatus: 'archived_until_escalating' },
  ],
  [
    'Archive for 24 h',
    (a, id) => a.archiveFor([id], 1440, 'c1'),
    {},
    { status: 'ignored', substatus: 'archived_until_condition_met' },
  ],
]) {
  test(`Undo after ${name}: the toast has "Undo", a click sends status unresolved and puts it into the cache`, async () => {
    reset();
    const id = String(100 + name.length);
    const { query, calls } = setup(
      base({
        [REQ.issuesUpdate]: (_input, n) =>
          n === 1 ? echo(id, after)() : echo(id, { status: 'unresolved', substatus: 'ongoing' })(),
      }),
    );
    seedCard(query, id, seed);
    await run(actions, id);
    await tick();
    assert.ok(undoButton(), 'the toast carries the button');
    await clickUndo();
    assert.deepEqual(patchesOf(calls).at(-1), { status: 'unresolved' });
    assert.equal(updates(calls).length, 2);
    assert.equal(statusOf(query, id), 'unresolved');
    assert.deepEqual(toastTexts().at(-1), 'actions.done.undone');
    assert.equal(undoButton(), null, 'Undo of an Undo is not offered');
  });
}

test('Undo after Bookmark: the opposite value; after Remove bookmark — back to true', async () => {
  reset();
  const { query, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  seedCard(query, '111');
  await actions.bookmark(['111'], true, 'c1');
  await clickUndo();
  assert.deepEqual(patchesOf(calls), [{ isBookmarked: true }, { isBookmarked: false }]);
  assert.equal(query.get(keys.issue('c1', '111')).isBookmarked, false);
  await actions.bookmark(['111'], false, 'c1');
  await clickUndo();
  assert.deepEqual(patchesOf(calls).slice(2), [{ isBookmarked: false }, { isBookmarked: true }]);
});

test('Undo after Assign: the previous assignee from the cache (before the action), or unassign if there was none; the cache gets it back', async () => {
  reset();
  const { query, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  const ann = { type: 'user', id: '5', name: 'Ann' };
  const team = { type: 'team', id: '8', name: 'web' };
  seedCard(query, '121', { assignedTo: ann });
  seedCard(query, '122');
  await actions.assign(['121'], team, 'c1');
  assert.deepEqual(query.get(keys.issue('c1', '121')).assignedTo, team);
  await clickUndo();
  assert.deepEqual(patchesOf(calls), [{ assignedTo: 'team:8' }, { assignedTo: 'user:5' }]);
  assert.deepEqual(query.get(keys.issue('c1', '121')).assignedTo, ann, 'the previous assignee is back in the cache');
  await actions.assign(['122'], ann, 'c1');
  await clickUndo();
  assert.deepEqual(patchesOf(calls).slice(2), [{ assignedTo: 'user:5' }, { assignedTo: '' }]);
  assert.equal(query.get(keys.issue('c1', '122')).assignedTo, null);
});

test('Undo: the previous value is read from a list row too; with no copy of the issue in the panel — no Undo for Assign', async () => {
  reset();
  const { query, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  const ann = { type: 'user', id: '5', name: 'Ann' };
  query.client.setQueryData(LIST_KEY, {
    pages: [{ items: [issueOf('131', { assignedTo: ann })], next: null }],
    pageParams: [undefined],
  });
  await actions.assign(['131'], null, 'c1');
  await clickUndo();
  assert.deepEqual(patchesOf(calls), [{ assignedTo: '' }, { assignedTo: 'user:5' }]);
  assert.deepEqual(listRow(query, '131').assignedTo, ann);
  toastsEl.replaceChildren();
  await actions.assign(['132'], ann, 'c1');
  assert.equal(undoButton(), null, 'nothing known about the previous assignee');
});

test('Undo after Unresolve: back to resolved or to a restorable archive; an archive for a duration is not restorable — no button', async () => {
  reset();
  const { query, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  seedCard(query, '141', { status: 'resolved', substatus: null });
  seedCard(query, '142', { status: 'ignored', substatus: 'archived_forever' });
  seedCard(query, '143', { status: 'ignored', substatus: 'archived_until_condition_met' });
  await actions.unresolve(['141'], null, 'c1');
  await clickUndo();
  await actions.unresolve(['142'], null, 'c1');
  await clickUndo();
  assert.deepEqual(patchesOf(calls), [
    { status: 'unresolved' },
    { status: 'resolved' },
    { status: 'unresolved' },
    { status: 'ignored', substatus: 'archived_forever' },
  ]);
  toastsEl.replaceChildren();
  await actions.unresolve(['143'], null, 'c1');
  assert.equal(undoButton(), null);
});

test('Undo error: an error toast, the cache is back at the state after the action, the issue is re-read from Sentry, nothing stays busy', async () => {
  reset();
  const { query, calls } = setup(
    base({
      [REQ.issuesUpdate]: (_input, n) =>
        n === 1
          ? echo('151', { status: 'resolved', substatus: null })()
          : Promise.reject(fail('sentry_unavailable', 'down')),
      [REQ.issuesGet]: () => issueOf('151', { status: 'resolved', substatus: null, title: 'Server state' }),
    }),
  );
  seedCard(query, '151');
  query.client.setQueryData(LIST_KEY, { pages: [{ items: [issueOf('151')], next: null }], pageParams: [undefined] });
  await actions.resolve(['151'], null, 'c1');
  await clickUndo();
  await tick();
  assert.ok(toastTexts().includes('[sentry_unavailable] down'), 'the error toast');
  assert.equal(statusOf(query, '151'), 'resolved', 'not stuck in the optimistic unresolved');
  assert.equal(listRow(query, '151').status, 'resolved');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 1, 'the issue is re-read after the failed Undo');
  assert.equal(query.get(keys.issue('c1', '151')).title, 'Server state');
  // not busy: the next action on the issue goes through
  await actions.unresolve(['151'], null, 'c1');
  assert.equal(updates(calls).length, 3);
});

test('Undo on another connection (switched in the meantime) sends nothing', async () => {
  reset();
  const { ctx, query, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  seedCard(query, '161');
  await actions.resolve(['161'], null, 'c1');
  query.client.setQueryData(keys.connections(), {
    connections: [CONN, { ...CONN, id: 'c2' }],
    activeId: 'c2',
  });
  ctx.stores.conn.set({ activeId: 'c2' }, 'test');
  await clickUndo();
  assert.equal(updates(calls).length, 1);
  assert.equal(toastTexts().at(-1), 'actions.undoUnavailable', 'the user is told why nothing happened');
});

const clickUndoOf = async (toastIndex) => {
  toastsEl.children[toastIndex].querySelector('.toast-act').emit('click', { stopPropagation() {} });
  await tick();
};

test('A stale Undo: Assign A→B, then Assign C — the old Undo (back to A) is not sent, a toast explains; the newer one still works', async () => {
  reset();
  const { query, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  const a = { type: 'user', id: '1', name: 'A' };
  const b = { type: 'user', id: '2', name: 'B' };
  const c = { type: 'team', id: '3', name: 'C' };
  seedCard(query, '171', { assignedTo: a });
  await actions.assign(['171'], b, 'c1');
  await actions.assign(['171'], c, 'c1');
  assert.equal(updates(calls).length, 2);
  await clickUndoOf(0);
  assert.equal(updates(calls).length, 2, 'the request did not go out');
  assert.equal(toastTexts().at(-1), 'actions.undoUnavailable');
  assert.deepEqual(query.get(keys.issue('c1', '171')).assignedTo, c, 'the newer state is intact');
  await clickUndoOf(0); // the first toast is gone after its click; index 0 is now the newer one
  assert.deepEqual(patchesOf(calls).at(-1), { assignedTo: 'user:2' }, 'the newer Undo goes back to B');
});

test('A stale Undo: Resolve, then Archive — the old Undo is not sent', async () => {
  reset();
  const { query, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  seedCard(query, '181');
  await actions.resolve(['181'], null, 'c1');
  await actions.archiveUntilEscalating(['181'], null, 'c1');
  await clickUndoOf(0);
  assert.equal(updates(calls).length, 2);
  assert.equal(statusOf(query, '181'), 'ignored');
  assert.equal(toastTexts().at(-1), 'actions.undoUnavailable');
});

test('A stale Undo: the issue was changed from outside (another panel wrote the card cache: archive → forever) — not sent', async () => {
  reset();
  const { query, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  seedCard(query, '191');
  await actions.archiveUntilEscalating(['191'], null, 'c1');
  query.client.setQueryData(
    keys.issue('c1', '191'),
    issueOf('191', { status: 'ignored', substatus: 'archived_forever' }),
  );
  await clickUndoOf(0);
  assert.equal(updates(calls).length, 1);
  assert.equal(toastTexts().at(-1), 'actions.undoUnavailable');
});

test('A stale Undo: an action on the issue is in flight — Undo is not sent', async () => {
  reset();
  const gate = deferred();
  const { query, calls } = setup(
    base({ [REQ.issuesUpdate]: (_input, n) => (n === 1 ? { updated: [] } : gate.promise) }),
  );
  seedCard(query, '201');
  await actions.resolve(['201'], null, 'c1');
  const second = actions.bookmark(['201'], true, 'c1');
  await tick();
  await clickUndoOf(0);
  assert.equal(updates(calls).length, 2, 'only Resolve and the pending Bookmark');
  assert.equal(toastTexts().at(-1), 'actions.undoUnavailable');
  gate.resolve({ updated: [] });
  await second;
});
