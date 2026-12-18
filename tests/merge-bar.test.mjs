import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { FakeEl, installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
console.warn = () => {};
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
const { cardState, keys, listState, notifyState, timeoutOf } = await import('../panel/core/queries.js');
const { connState } = await import('../panel/core/conn.js');
const { createRouter } = await import('../panel/core/router.js');
const { toast } = await import('../panel/core/overlays.js');
const { MergeBar } = await import('../panel/views/merge-bar.js');

globalThis.window = { innerWidth: 1200 };

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const fail = (code, text = 'boom') => Object.assign(new Error(`[${code}] ${text}`), { code });
const CONN = { id: 'c1', name: 'Self', url: 'https://sentry.example', org: 'acme' };
const ITEM = {
  issueId: '10',
  shortId: 'WEB-1A',
  workspaceId: 'ws1',
  branch: 'feat/x',
  target: 'origin/main',
  commit: 'abc1234',
  createdAt: 1,
};
const issue = (extra = {}) => ({
  id: '10',
  shortId: 'WEB-1A',
  title: 'T',
  status: 'resolved',
  substatus: null,
  assignedTo: null,
  isBookmarked: false,
  hasSeen: true,
  project: { slug: 'web' },
  ...extra,
});
const SWITCH = { available: true, reason: null, enabled: false, repo: 'github.com/acme/app' };

const kits = [];
after(() => {
  for (const kit of kits) {
    kit.destroy();
  }
});

function setup(handlers = {}, { conn = CONN } = {}) {
  const calls = [];
  const all = {
    [REQ.mergePending]: () => ({ items: [ITEM] }),
    [REQ.autocloseGet]: () => SWITCH,
    [REQ.mergeCheck]: () => ({ started: true }),
    ...handlers,
  };
  const request = async (name, input, timeoutMs) => {
    calls.push([name, input, timeoutMs]);
    return all[name](input, calls.filter((c) => c[0] === name).length);
  };
  const query = createQueryKit({ request, timeoutOf, focus: false });
  kits.push(query);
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
    overlays: { toast },
  });
  query.client.setQueryData(keys.connections(), { connections: [conn], activeId: 'c1' });
  const of = (name) => calls.filter((c) => c[0] === name);
  return { ctx, calls, of, query };
}

const main = new Outlet(slots.main, 'main');
const mount = async (ctx) => {
  toastsEl.replaceChildren();
  const bar = main.show(MergeBar, ctx, { connectionId: 'c1' });
  await tick();
  return bar;
};
const findAll = (node, pred) => [...(pred(node) ? [node] : []), ...node.children.flatMap((c) => findAll(c, pred))];
const isOff = (el) => el.attrs.disabled !== undefined;
const toastTexts = () => toastsEl.children.map((t) => t.querySelector('.grow').text);
const undoButton = () => toastsEl.querySelector('.toast-act');
const resolveBtn = (bar) => bar.$('.primary');

test('a proposal is a banner with the branch and the issue as text; the check runs on show; nothing else is requested', async () => {
  const { ctx, of, calls } = setup();
  const hostile = { ...ITEM, branch: '<img src=x onerror=alert(1)>', shortId: '<b>X</b>' };
  const bar = await mount(setup({ [REQ.mergePending]: () => ({ items: [hostile] }) }).ctx);
  assert.equal(findAll(bar.root, (n) => n.tag === 'img' || n.tag === 'b').length, 0, 'text only, never markup');
  assert.equal(bar.$$('.merge-banner').length, 1);
  const own = await mount(ctx);
  assert.equal(own.$$('.merge-banner').length, 1);
  assert.equal(of(REQ.mergeCheck).length, 1);
  assert.equal(of(REQ.mergeResolve).length, 0);
  assert.equal(of(REQ.issuesUpdate).length, 0);
  assert.deepEqual(calls.map((c) => c[0]).sort(), [REQ.autocloseGet, REQ.mergeCheck, REQ.mergePending].sort());
});

test('no proposals and no switch: the bar is empty', async () => {
  const { ctx } = setup({
    [REQ.mergePending]: () => ({ items: [] }),
    [REQ.autocloseGet]: () => ({ available: false, reason: 'no_remote', enabled: false, repo: null }),
  });
  const bar = await mount(ctx);
  assert.equal(bar.root.children.length, 0);
});

test('the switch: shown for a repository, a change sends autoclose.set and keeps the answer', async () => {
  const { ctx, of, query } = setup({ [REQ.autocloseSet]: ({ enabled }) => ({ ...SWITCH, enabled }) });
  const bar = await mount(ctx);
  const [box] = findAll(bar.root, (n) => n.tag === 'input');
  assert.equal(box.attrs.type ?? box.type, 'checkbox');
  box.emit('change', { target: { checked: true } });
  await tick();
  assert.deepEqual(of(REQ.autocloseSet)[0][1], { enabled: true });
  assert.equal(query.get(keys.autoclose()).enabled, true);
});

test('the switch: a refusal is a toast, not a silent change', async () => {
  const { ctx } = setup({
    [REQ.autocloseSet]: () => {
      throw fail('merge_no_repo');
    },
  });
  const bar = await mount(ctx);
  findAll(bar.root, (n) => n.tag === 'input')[0].emit('change', { target: { checked: true } });
  await tick();
  assert.equal(toastTexts().length, 1);
});

test('Resolve click: one merge.resolve with the long timeout, then the usual toast with Undo that goes through issues.update', async () => {
  let resolved = false;
  const { ctx, of, query } = setup({
    [REQ.mergePending]: () => ({ items: resolved ? [] : [ITEM] }),
    [REQ.mergeResolve]: () => {
      resolved = true;
      return { outcome: 'resolved', inNextRelease: true, commented: true, issue: issue() };
    },
    [REQ.issuesUpdate]: ({ patch }) => ({ updated: [issue({ status: patch.status, substatus: 'ongoing' })] }),
  });
  const bar = await mount(ctx);
  resolveBtn(bar).emit('click');
  resolveBtn(bar)?.emit('click');
  await tick();
  assert.equal(of(REQ.mergeResolve).length, 1, 'a second click while busy sends nothing');
  assert.deepEqual(of(REQ.mergeResolve)[0][1], { connectionId: 'c1', issueId: '10', workspaceId: 'ws1' });
  assert.equal(of(REQ.mergeResolve)[0][2], 120000);
  assert.equal(query.get(keys.issue('c1', '10')).status, 'resolved');
  assert.equal(toastTexts().at(-1), 'merge.done');
  assert.equal(bar.$$('.merge-banner').length, 0, 'the banner is gone once the proposal is settled');
  assert.equal(of(REQ.issuesUpdate).length, 0, 'nothing else is written before Undo');
  assert.ok(undoButton(), 'the toast carries Undo');
  undoButton().emit('click', { stopPropagation() {} });
  await tick();
  assert.equal(of(REQ.issuesUpdate).length, 1);
  assert.deepEqual(of(REQ.issuesUpdate)[0][1], { connectionId: 'c1', ids: ['10'], patch: { status: 'unresolved' } });
  assert.equal(query.get(keys.issue('c1', '10')).status, 'unresolved');
});

test('Resolve: a comment that failed is said so; an issue that is no longer unresolved changes nothing and has no Undo', async () => {
  let out = { outcome: 'resolved', commented: false, issue: issue() };
  const { ctx, of } = setup({ [REQ.mergeResolve]: () => out });
  let bar = await mount(ctx);
  resolveBtn(bar).emit('click');
  await tick();
  assert.equal(toastTexts().at(-1), 'merge.doneNoComment');
  out = { outcome: 'not_unresolved', status: 'resolved' };
  bar = await mount(ctx);
  resolveBtn(bar).emit('click');
  await tick();
  assert.equal(toastTexts().at(-1), 'merge.notUnresolved');
  assert.equal(undoButton(), null);
  assert.equal(of(REQ.issuesUpdate).length, 0);
});

test('Resolve: a worker error is a toast, the banner stays for another try', async () => {
  const { ctx, of } = setup({
    [REQ.mergeResolve]: () => {
      throw fail('sentry_forbidden', 'no access');
    },
  });
  const bar = await mount(ctx);
  resolveBtn(bar).emit('click');
  await tick();
  assert.equal(toastTexts().length, 1);
  assert.equal(undoButton(), null);
  assert.equal(bar.$$('.merge-banner').length, 1);
  assert.equal(isOff(resolveBtn(bar)), false, 'the button is free again');
  resolveBtn(bar).emit('click');
  await tick();
  assert.equal(of(REQ.mergeResolve).length, 2);
});

test('Dismiss sends merge.dismiss and takes the worker answer as the new list', async () => {
  const { ctx, of } = setup({ [REQ.mergeDismiss]: () => ({ items: [] }) });
  const bar = await mount(ctx);
  bar.$('.icon-btn').emit('click');
  await tick();
  assert.deepEqual(of(REQ.mergeDismiss)[0][1], { connectionId: 'c1', issueId: '10', workspaceId: 'ws1' });
  assert.equal(bar.$$('.merge-banner').length, 0);
  assert.equal(of(REQ.mergeResolve).length, 0);
});

test('a token without event:write cannot press Resolve', async () => {
  const { ctx } = setup({}, { conn: { ...CONN, scopes: ['event:read', 'org:read'] } });
  const bar = await mount(ctx);
  assert.equal(isOff(resolveBtn(bar)), true);
  const allowed = setup({}, { conn: { ...CONN, scopes: ['event:read', 'event:write'] } });
  assert.equal(isOff(resolveBtn(await mount(allowed.ctx))), false);
});
