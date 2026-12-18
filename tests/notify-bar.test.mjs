import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore, isSerializable } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { installFakePage } from './helpers/fake-page.mjs';

const { slots } = installFakePage();
console.warn = () => {};

const { REQ } = await import('../panel/core/transport.js');
Object.assign(REQ, REQUESTS);
const { keys, notifyState, timeoutOf } = await import('../panel/core/queries.js');
const { NotifyBar, applyPoll } = await import('../panel/views/notify-bar.js');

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

const kits = [];
after(() => {
  for (const kit of kits) {
    kit.destroy();
  }
});

function setup(handlers = {}) {
  const calls = [];
  const toasts = [];
  const request = async (name, input, timeoutMs) => {
    calls.push([name, input, timeoutMs]);
    return handlers[name]?.(input, calls.filter((c) => c[0] === name).length) ?? {};
  };
  const query = createQueryKit({ request, timeoutOf, focus: false });
  kits.push(query);
  const ctx = Object.freeze({
    query,
    stores: { notify: createStore(notifyState(), { name: 'notify', strict: true }) },
    overlays: { toast: (msg, kind) => toasts.push([msg, kind]) },
  });
  return { ctx, calls, toasts, query };
}

// One Outlet per file: the next show destroys the previous bar (like a connection change recreating IssueList).
const main = new Outlet(slots.main, 'main');
const mountBar = (ctx, connectionId = 'c1') => main.show(NotifyBar, ctx, { connectionId });
const checkBtn = (bar) => bar.$('.btn');
// In the fake DOM, disabled is an attribute (h() sets the property only on elements that have it).
const isOff = (bar) => checkBtn(bar).attrs.disabled !== undefined;
const checks = (calls) => calls.filter((c) => c[0] === REQ.notifyCheck);

test('applyPoll: { fresh } accumulates the counter, checkedAt comes from the event; without fields the store is unchanged; no requests', () => {
  const { ctx, calls } = setup();
  const store = ctx.stores.notify;
  const seen = [];
  store.subscribe((s) => seen.push(s));
  applyPoll(store, { fresh: 2, checkedAt: 100 });
  applyPoll(store, { fresh: 3 });
  assert.deepEqual(store.get(), { checkedAt: 100, unseen: 5 });
  applyPoll(store, { ids: ['1'], connectionId: 'c1' });
  applyPoll(store, undefined);
  assert.equal(seen.length, 2, 'events without { fresh, checkedAt } do not touch the store');
  assert.ok(isSerializable(store.get()));
  assert.equal(calls.length, 0, 'no requests and no list refetch: the poller only changes the notify store');
});

test('NotifyBar: renders from the notify store — "N new" and the time; an empty store — only the button', () => {
  const { ctx } = setup();
  const bar = mountBar(ctx);
  assert.equal(bar.$('.badge'), null);
  assert.equal(bar.$('.notify-time').text, '');
  ctx.stores.notify.set({ unseen: 3, checkedAt: Date.now() });
  assert.equal(bar.$('.badge').text, 'notify.newIssues');
  assert.ok(bar.$('.notify-time').text.includes('notify.checkedAt'));
  ctx.stores.notify.set({ unseen: 0 });
  assert.equal(bar.$('.badge'), null);
});

test('NotifyBar: "N new" refetches the lists of the panel connection (invalidate by prefix)', async () => {
  const { ctx, calls, query } = setup({ [REQ.issuesList]: () => ({ items: [], next: null }) });
  const obs = query.observe(
    { key: keys.issues('c1', { query: '', project: '', environment: '', statsPeriod: '24h', sort: 'date' }) },
    () => {},
  );
  await tick();
  const before = calls.filter((c) => c[0] === REQ.issuesList).length;
  ctx.stores.notify.set({ unseen: 2 });
  const bar = mountBar(ctx, 'c1');
  bar.$('.badge').emit('click');
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesList).length, before + 1);
  assert.equal(
    ctx.stores.notify.get().unseen,
    2,
    'the click itself does not reset the counter — a fresh list load does',
  );
  obs.destroy();
});

test('notify.check: 50 s timeout (30 s poll + 15 s regressions + margin), the button greys out during the request, a repeat click sends no second one, success — time and toast', async () => {
  const gate = deferred();
  const { ctx, calls, toasts } = setup({ [REQ.notifyCheck]: () => gate.promise });
  const bar = mountBar(ctx);
  checkBtn(bar).emit('click');
  checkBtn(bar).emit('click');
  await tick();
  assert.equal(checks(calls).length, 1);
  assert.deepEqual(checks(calls)[0].slice(1), [{}, 50000]);
  assert.equal(isOff(bar), true);
  assert.equal(checkBtn(bar).text, 'notify.checking');
  gate.resolve({ fresh: 2, checkedAt: 777 });
  await tick();
  assert.equal(ctx.stores.notify.get().checkedAt, 777);
  assert.equal(ctx.stores.notify.get().unseen, 0, 'the check does not touch the poller\'s "N new" counter');
  assert.equal(toasts.at(-1)[0], 'notify.checkDone');
  assert.equal(isOff(bar), false);
  assert.equal(checkBtn(bar).text, 'notify.checkNow');
});

test('notify.check: error and timeout — a toast, the button does not stick, the next check goes out; "no new" — its own toast', async () => {
  let mode = 'timeout';
  const { ctx, calls, toasts } = setup({
    [REQ.notifyCheck]: () => {
      if (mode === 'timeout') {
        return Promise.reject(fail('timeout', 'slow'));
      }
      return { fresh: 0, checkedAt: 5 };
    },
  });
  const bar = mountBar(ctx);
  checkBtn(bar).emit('click');
  await tick();
  assert.equal(toasts.at(-1)[1], 'error');
  assert.equal(isOff(bar), false, 'after a timeout the button is active again');
  mode = 'ok';
  checkBtn(bar).emit('click');
  await tick();
  assert.equal(checks(calls).length, 2);
  assert.equal(toasts.at(-1)[0], 'notify.checkNone');
  assert.equal(ctx.stores.notify.get().checkedAt, 5);
});

test('notify.check: the bar is recreated (connection change) while a check runs — the new one shows "Checking…", the response reaches the store', async () => {
  const gate = deferred();
  const { ctx, calls, toasts } = setup({ [REQ.notifyCheck]: () => gate.promise });
  const first = mountBar(ctx, 'c1');
  checkBtn(first).emit('click');
  await tick();
  const second = mountBar(ctx, 'c2');
  await tick();
  assert.equal(first.destroyed, true);
  assert.equal(isOff(second), true, 'the running check is visible to the new bar');
  checkBtn(second).emit('click');
  await tick();
  assert.equal(checks(calls).length, 1, 'a second check is not sent while the first runs');
  gate.resolve({ fresh: 1, checkedAt: 42 });
  await tick();
  assert.equal(ctx.stores.notify.get().checkedAt, 42, 'the mutation callbacks outlived the destroyed bar');
  assert.equal(toasts.length, 1);
  assert.equal(isOff(second), false);
});
