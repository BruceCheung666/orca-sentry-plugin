import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { FakeEl, installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
console.warn = () => {};
// Длинные таймеры тостов не должны держать процесс теста.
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

// Действия текущего теста (набор привязан к kit теста): setup подставляет его до первого вызова.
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
  // Подключение панели — из кеша connections.list (currentConn): действие на чужом подключении не уходит.
  query.client.setQueryData(keys.connections(), { connections: [CONN], activeId: 'c1' });
  actions = actionsFor(ctx);
  return { ctx, calls, query };
}

const LIST_KEY = keys.issues('c1', listState().filters);
/** Список в кеше: одна страница, как отдаёт observeInfinite ({ pages, pageParams }). */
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
const toastTexts = () => toastsEl.children.map((t) => t.text);
const buttons = (main) => main.current.$('.card-actions').querySelectorAll('.btn');
const statusOf = (query, id = '1') => query.get(keys.issue('c1', id)).status;

test('issues.update из карточки: оптимистично в кеше → ответ Sentry заменяет, шапка перерисована своей подпиской, таймаут и вход как раньше', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls, query } = setup(base({ [REQ.issuesUpdate]: () => gate.promise }));
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props);
  await tick();
  assert.equal(main.current.$('.badge').cls.includes('st-unresolved'), true);
  actions.resolve(['1'], null, 'c1');
  await tick();
  assert.equal(statusOf(query), 'resolved', 'оптимистично');
  assert.equal(main.current.$('.badge').cls.includes('st-resolved'), true, 'шапка перерисована по кешу');
  assert.equal(buttons(main).length, 2, 'Unresolve + Assign');
  assert.ok(
    buttons(main).every((b) => b.disabled === true),
    'пока идёт запрос кнопки заблокированы (kit.mutating)',
  );
  assert.deepEqual(updates(calls), [
    [REQ.issuesUpdate, { connectionId: 'c1', ids: ['1'], patch: { status: 'resolved' } }, 40000],
  ]);
  gate.resolve({ updated: [issueOf('1', { status: 'resolved', substatus: null, title: 'From Sentry' })] });
  await tick();
  assert.equal(query.get(keys.issue('c1', '1')).title, 'From Sentry', 'ответ Sentry — в кеше');
  assert.equal(main.current.$('.card-title').text, 'From Sentry');
  assert.ok(buttons(main).every((b) => b.disabled === false));
  assert.deepEqual(toastTexts(), ['actions.done.resolved']);
});

test('issues.update: повторное действие над той же issue, пока идёт первое, не отправляется', async () => {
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

test('issues.update: ошибка — откат кеша к снимку, тост ошибки, кнопки разблокированы; строка списка откатывается тоже', async () => {
  reset();
  const { ctx, query } = setup(base({ [REQ.issuesUpdate]: () => Promise.reject(fail('sentry_unavailable', 'down')) }));
  seedList(query, [issueOf('1'), issueOf('2')]);
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props);
  await tick();
  await actions.resolve(['1'], null, 'c1');
  await tick();
  assert.equal(statusOf(query), 'unresolved', 'кеш откатан');
  assert.equal(listRow(query).status, 'unresolved', 'строка списка откатана');
  assert.equal(listRow(query).substatus, 'ongoing');
  assert.equal(main.current.$('.badge').cls.includes('st-unresolved'), true);
  assert.deepEqual(toastTexts(), ['[sentry_unavailable] down'], 'тост с текстом ошибки');
  assert.ok(buttons(main).every((b) => b.disabled === false));
});

test('issues.update: оптимистично правит строку списка (до ответа), ответ Sentry подменяет поля действий; чужие строки не тронуты', async () => {
  reset();
  const gate = deferred();
  const { query } = setup(base({ [REQ.issuesUpdate]: () => gate.promise }));
  seedList(query, [issueOf('1'), issueOf('2')]);
  const other = listRow(query, '2');
  const run = actions.assign(['1'], { type: 'user', id: '9', name: 'Ann' }, 'c1');
  await tick();
  assert.deepEqual(listRow(query).assignedTo, { type: 'user', id: '9', name: 'Ann' }, 'оптимистично');
  assert.equal(listRow(query, '2'), other, 'строка без правки — тот же объект (identity для diff списка)');
  gate.resolve({
    updated: [issueOf('1', { assignedTo: { type: 'user', id: '9', name: 'Ann B.' }, title: 'Not a list field' })],
  });
  await run;
  assert.equal(listRow(query).assignedTo.name, 'Ann B.', 'ответ Sentry — в строке');
  assert.equal(listRow(query).title, 'Title 1', 'поля вне ACTION_FIELDS из ответа не берутся');
});

test('issues.update: 403 — тост с подсказкой про event:write', async () => {
  reset();
  const { ctx } = setup(base({ [REQ.issuesUpdate]: () => Promise.reject(fail('sentry_forbidden', 'no')) }));
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props);
  await tick();
  await actions.resolve(['1'], null, 'c1');
  assert.ok(toastTexts()[0].startsWith('[sentry_forbidden] no. '), 'текст ошибки и подсказка scopes');
});

test('issues.update: таймаут — без отката, фактическое состояние перечитывается из Sentry и кладётся в кеш', async () => {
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
  assert.equal(statusOf(query), 'resolved', 'PUT дошёл до Sentry — состояние из перечитывания');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2);
  assert.deepEqual(toastTexts(), ['actions.timeoutRechecked']);
  assert.equal(main.current.$('.badge').cls.includes('st-resolved'), true);
});

test('issues.update: действие из строки списка меняет и строку, и открытую карточку (кеш)', async () => {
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

test('issues.update: другое подключение (сменили, пока открыто меню) — ничего не отправляется', async () => {
  reset();
  const { ctx, calls } = setup(base({ [REQ.issuesUpdate]: () => ({ updated: [] }) }));
  new Outlet(slots.main, 'main').show(IssueCard, ctx, props);
  await tick();
  ctx.query.client.setQueryData(keys.connections(), { connections: [CONN, { ...CONN, id: 'c2' }], activeId: 'c2' });
  await actions.resolve(['1'], null, 'c1');
  assert.equal(updates(calls).length, 0);
});

test('issues.changed из другой панели: затронутая открытая issue перечитывается и обновляет карточку; свои id и чужие без копии — нет', async () => {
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
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'чужая 999 без копии не читалась');
  assert.equal(main.current.$('.card-title').text, 'Changed elsewhere');
  await changed(ctx, ['7'], 'other-conn');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'событие другого подключения игнорируется');
  await refreshChanged({ fresh: 3, checkedAt: 1 }, ctx);
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'событие поллера { fresh } — не наше');
});

test('issues.changed: строка списка без открытой карточки перечитывается и получает поля действий; прочие поля строки остаются', async () => {
  reset();
  const { ctx, calls, query } = setup(
    base({ [REQ.issuesGet]: ({ id }) => issueOf(id, { status: 'resolved', substatus: null, title: 'Fresh title' }) }),
  );
  seedList(query, [issueOf('5', { level: 'error' }), issueOf('6')]);
  await changed(ctx, ['5', '999'], 'c1');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 1, 'только строка, которая есть в списке');
  assert.equal(listRow(query, '5').status, 'resolved');
  assert.equal(listRow(query, '5').level, 'error', 'level строки не затёрт (его нет в issues.get)');
  assert.equal(listRow(query, '5').title, 'Title 5', 'не поле действий — из строки');
});

test('issues.update: таймаут — кнопки карточки разблокированы после перечитывания: данные совпали с оптимистичными', async () => {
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
    'пока идёт перечитывание — заблокированы',
  );
  gate.resolve(issueOf('21', { status: 'resolved', substatus: null }));
  await run;
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2);
  assert.ok(buttons(main).length > 0);
  assert.ok(
    buttons(main).every((b) => b.disabled === false),
    'после перечитывания — доступны',
  );
});

test('issues.update: таймаут и сбой перечитывания — кнопки карточки всё равно разблокированы', async () => {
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
    'перечитывание упало — кнопки не мертвы',
  );
});

test('перечитывание после таймаута и issues.changed — без повторов (retry: false): сбой сети читается один раз', async () => {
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
  // Глобальная политика kit повторила бы network_error: она включается в настройках клиента.
  const defaults = ctx.query.client.getDefaultOptions();
  ctx.query.client.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retry: 1, retryDelay: 0 } });
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, { ...props, issueId: '23' });
  await tick();
  await actions.resolve(['23'], null, 'c1');
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'одно перечитывание без повтора');
});

test('issues.changed: занятые (идёт своё действие) id не перечитываются', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup(base({ [REQ.issuesUpdate]: () => gate.promise }));
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, { ...props, issueId: '31' });
  await tick();
  const run = actions.resolve(['31'], null, 'c1');
  await tick();
  await changed(ctx, ['31'], 'c1'); // снимает метку «своё событие»
  await changed(ctx, ['31'], 'c1');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 1, 'пока действие идёт — чтения нет');
  gate.resolve({ updated: [] });
  await run;
  await tick();
  await changed(ctx, ['31'], 'c1');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 2, 'после действия — читается');
});
