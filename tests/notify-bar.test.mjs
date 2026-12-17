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

// Один Outlet на файл: следующий show уничтожает прежнюю полосу (как смена подключения пересоздаёт IssueList).
const main = new Outlet(slots.main, 'main');
const mountBar = (ctx, connectionId = 'c1') => main.show(NotifyBar, ctx, { connectionId });
const checkBtn = (bar) => bar.$('.btn');
// В фейковом DOM disabled — атрибут (h() ставит свойство только у элементов, где оно есть).
const isOff = (bar) => checkBtn(bar).attrs.disabled !== undefined;
const checks = (calls) => calls.filter((c) => c[0] === REQ.notifyCheck);

test('applyPoll: { fresh } копит счётчик, checkedAt берётся из события; без полей — store не меняется; запросов нет', () => {
  const { ctx, calls } = setup();
  const store = ctx.stores.notify;
  const seen = [];
  store.subscribe((s) => seen.push(s));
  applyPoll(store, { fresh: 2, checkedAt: 100 });
  applyPoll(store, { fresh: 3 });
  assert.deepEqual(store.get(), { checkedAt: 100, unseen: 5 });
  applyPoll(store, { ids: ['1'], connectionId: 'c1' });
  applyPoll(store, undefined);
  assert.equal(seen.length, 2, 'события без { fresh, checkedAt } store не трогают');
  assert.ok(isSerializable(store.get()));
  assert.equal(calls.length, 0, 'ни запросов, ни перезапроса списка: поллер меняет только store notify');
});

test('NotifyBar: рисует из store notify — «N new» и время; пустой store — только кнопка', () => {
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

test('NotifyBar: «N new» перезапрашивает списки подключения панели (invalidate по префиксу)', async () => {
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
  assert.equal(ctx.stores.notify.get().unseen, 2, 'сам клик счётчик не сбрасывает — это делает свежая загрузка списка');
  obs.destroy();
});

test('notify.check: таймаут 40 с, кнопка гаснет на время запроса, повторный клик не шлёт второй, успех — время и тост', async () => {
  const gate = deferred();
  const { ctx, calls, toasts } = setup({ [REQ.notifyCheck]: () => gate.promise });
  const bar = mountBar(ctx);
  checkBtn(bar).emit('click');
  checkBtn(bar).emit('click');
  await tick();
  assert.equal(checks(calls).length, 1);
  assert.deepEqual(checks(calls)[0].slice(1), [{}, 40000]);
  assert.equal(isOff(bar), true);
  assert.equal(checkBtn(bar).text, 'notify.checking');
  gate.resolve({ fresh: 2, checkedAt: 777 });
  await tick();
  assert.equal(ctx.stores.notify.get().checkedAt, 777);
  assert.equal(ctx.stores.notify.get().unseen, 0, 'счётчик «N new» поллера проверка не трогает');
  assert.equal(toasts.at(-1)[0], 'notify.checkDone');
  assert.equal(isOff(bar), false);
  assert.equal(checkBtn(bar).text, 'notify.checkNow');
});

test('notify.check: ошибка и таймаут — тост, кнопка не залипает, следующая проверка уходит; «нет новых» — свой тост', async () => {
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
  assert.equal(isOff(bar), false, 'после таймаута кнопка снова активна');
  mode = 'ok';
  checkBtn(bar).emit('click');
  await tick();
  assert.equal(checks(calls).length, 2);
  assert.equal(toasts.at(-1)[0], 'notify.checkNone');
  assert.equal(ctx.stores.notify.get().checkedAt, 5);
});

test('notify.check: полоса пересоздана (смена подключения), пока проверка идёт, — новая показывает «Checking…», ответ доходит в store', async () => {
  const gate = deferred();
  const { ctx, calls, toasts } = setup({ [REQ.notifyCheck]: () => gate.promise });
  const first = mountBar(ctx, 'c1');
  checkBtn(first).emit('click');
  await tick();
  const second = mountBar(ctx, 'c2');
  await tick();
  assert.equal(first.destroyed, true);
  assert.equal(isOff(second), true, 'идущая проверка видна новой полосе');
  checkBtn(second).emit('click');
  await tick();
  assert.equal(checks(calls).length, 1, 'вторая проверка не уходит, пока первая идёт');
  gate.resolve({ fresh: 1, checkedAt: 42 });
  await tick();
  assert.equal(ctx.stores.notify.get().checkedAt, 42, 'колбэки мутации пережили уничтоженную полосу');
  assert.equal(toasts.length, 1);
  assert.equal(isOff(second), false);
});
