import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Component, Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
// Каталоги переводов в исходниках пустые — t() предупреждает о ключах (и возвращает ключ).
console.warn = () => {};

const { REQ } = await import('../panel/core/transport.js');
// В исходнике REQ пуст — build подставляет протокол; в тестах — то же самое руками.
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

// Экран-пустышка: описание { Cls, props }, как отдают вьюхи.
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

// У списка gcTime — час: таймеры сборки мусора держали бы процесс теста, поэтому kit'ы гасятся в конце файла.
const kits = [];
after(() => {
  for (const kit of kits) {
    kit.destroy();
  }
});

/** ctx на настоящем kit с подменой транспорта: handlers[имя](вход, номер вызова) → ответ или throw. */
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
      // Карточку открывали из списка под подключением c1 (его запоминает openIssue).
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

test('queries: ключ — имя хендлера и вход без пустых полей; префикс события находит все события issue', () => {
  assert.deepEqual(keys.connections(), [REQ.connectionsList, {}]);
  assert.deepEqual(keys.issue('c1', '7'), [REQ.issuesGet, { connectionId: 'c1', id: '7' }]);
  assert.deepEqual(keys.event('c1', '7'), [REQ.issuesEvent, { connectionId: 'c1', id: '7', eventId: 'latest' }]);
  assert.deepEqual(keys.event('c1', '7', 'abc').at(1), { connectionId: 'c1', id: '7', eventId: 'abc' });
  assert.deepEqual(keys.eventsOf('c1', '7'), [REQ.issuesEvent, { connectionId: 'c1', id: '7' }]);
  assert.deepEqual(keys.stats('c1', '7'), [REQ.issuesStats, { connectionId: 'c1', issueId: '7' }], 'префикс графиков');
  assert.deepEqual(keys.stats('c1', '7', '14d', null).at(1), { connectionId: 'c1', issueId: '7', statsPeriod: '14d' });
  assert.deepEqual(keys.stats('c1', '7', '14d', 'perf').at(1).issueCategory, 'perf');
  assert.deepEqual(keys.tags('c1', '7'), [REQ.issuesTags, { connectionId: 'c1', issueId: '7' }]);
  assert.equal(cardRefreshKeys('c1', '7').length, 4);
  assert.equal(timeoutOf(REQ.issuesGet), 40000);
  assert.equal(timeoutOf(REQ.issuesUpdate), 40000);
  assert.equal(timeoutOf(REQ.issuesStats), 20000);
  assert.equal(timeoutOf(REQ.connectionsList), undefined, 'умолчание транспорта');
});

test('IssueCard: запросы issue/событие/график/теги с таймаутами, ключи обновления — в ui.refreshKeys слота main, при destroy снимаются', async () => {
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
  assert.equal(view.$('.card-actions').querySelectorAll('.btn').length, 3, 'Resolve, Archive, Assign');
  assert.ok(view.$('.event-head'), 'шапка события');
  assert.ok(view.$('.graph-total'), 'график');
  assert.ok(view.$('.tagdist-tag'), 'теги');
  main.clear();
  assert.deepEqual(ui.get().refreshKeys, { main: [] });
});

test('IssueCard: пока ответа нет — скелет; быстрый переход на другую issue: поздний ответ прежней в карточку не попадает, лежит в своём ключе кеша', async () => {
  reset();
  const gate = deferred();
  const { ctx, query } = setup(standard({ [REQ.issuesGet]: ({ id }) => (id === '1' ? gate.promise : issueOf(id)) }));
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props({ issueId: '1' }));
  assert.ok(main.current.$('.card-skel'), 'скелет шапки');
  main.show(IssueCard, ctx, props({ issueId: '2' }));
  await tick();
  assert.equal(main.current.$('.card-title').text, 'Title 2');
  gate.resolve(issueOf('1'));
  await tick();
  assert.equal(slots.main.querySelectorAll('.card-title').length, 1);
  assert.equal(main.current.$('.card-title').text, 'Title 2');
  assert.equal(query.get(keys.issue('c1', '1')).title, 'Title 1', 'ответ устаревшего запроса — в кеше своего ключа');
});

test('IssueCard: ошибка issue — экран ошибки с «Повторить», повтор перечитывает; график и теги про ошибку не пишут', async () => {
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
  assert.ok(view.$('.empty').text.includes('card.issueNotFound'), '404 — текст «issue удалена»');
  assert.equal(view.$('.graph-slot').querySelector('.sec'), null, 'график скрыт, пока issue в ошибке');
  assert.equal(view.$('.tagdist-slot').querySelector('.sec'), null);
  view.$('.empty').querySelector('.btn').emit('click', {});
  await tick();
  assert.equal(callsOf(calls, REQ.issuesGet).length, 2);
  assert.equal(view.$('.card-title').text, 'Title 1');
  assert.ok(view.$('.graph-slot').querySelector('.sec'), 'после успеха график виден');
});

test('IssueCard: ошибка события — блок ошибки вместо события при живой шапке; «Повторить» перечитывает событие', async () => {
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

test('IssueCard: следующее событие — ключ меняется, предыдущее остаётся (loading), маршрут обновлён, кнопки заблокированы до ответа', async () => {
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
  // [oldest, prev, next, latest]: next доступна, prev — нет (previousEventID: null).
  assert.equal(navButtons()[2].attrs.disabled, undefined);
  assert.notEqual(navButtons()[1].attrs.disabled, undefined);
  navButtons()[2].emit('click', {});
  assert.equal(ctx.router.current.params.event, next);
  assert.ok(view.$('.card-event').cls.includes('loading'), 'прежнее событие на экране, помечено loading');
  assert.ok(view.$('.event-head'));
  assert.notEqual(navButtons()[2].attrs.disabled, undefined, 'пока идёт запрос — кнопки заблокированы');
  gate.resolve(eventOf('b', { eventID: next }));
  await tick();
  assert.ok(!view.$('.card-event').cls.includes('loading'));
  assert.deepEqual(callsOf(calls, REQ.issuesEvent).at(-1)[1], { connectionId: 'c1', id: '1', eventId: next });
});

test('Header: кнопка обновления на карточке — по ui.refreshKeys: крутится, пока идут запросы, клик перечитывает активные', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls, ui } = setup(
    standard({ [REQ.issuesGet]: ({ id }, n) => (n === 2 ? gate.promise : issueOf(id)) }),
  );
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  assert.equal(header.$('.refresh-btn'), null, 'без экрана с ключами и без legacy-refresh кнопки нет');
  const main = new Outlet(slots.main, 'main');
  main.show(IssueCard, ctx, props());
  assert.ok(header.$('.refresh-btn'), 'карточка опубликовала ключи — кнопка появилась');
  await tick();
  assert.ok(!header.$('.refresh-btn').cls.includes('spin'), 'всё загружено — не крутится');
  header.$('.refresh-btn').emit('click', {});
  await tick();
  assert.equal(callsOf(calls, REQ.issuesGet).length, 2, 'issue перечитана');
  assert.equal(callsOf(calls, REQ.issuesEvent).length, 2, 'открытое событие перечитано');
  assert.equal(callsOf(calls, REQ.issuesStats).length, 2);
  assert.equal(callsOf(calls, REQ.issuesTags).length, 2);
  assert.ok(header.$('.refresh-btn').cls.includes('spin'), 'issue ещё грузится — крутится');
  gate.resolve(issueOf('1', { title: 'Fresh' }));
  await tick();
  assert.ok(!header.$('.refresh-btn').cls.includes('spin'));
  assert.equal(main.current.$('.card-title').text, 'Fresh');
  main.clear();
  assert.equal(header.$('.refresh-btn'), null, 'карточки нет — ключи сняты, кнопка ушла');
  assert.deepEqual(ui.get().refreshKeys, { main: [] });
});

test('Header: ключи слота main важнее остальных, без main — объединение слотов', () => {
  reset();
  const { ctx, ui } = setup(standard());
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  ui.set({ refreshKeys: { side: [[REQ.issuesList, {}]] } });
  assert.deepEqual(header.refreshPrefixes(), [[REQ.issuesList, {}]]);
  ui.set({ refreshKeys: { side: [[REQ.issuesList, {}]], main: [keys.issue('c1', '1')] } });
  assert.deepEqual(header.refreshPrefixes(), [keys.issue('c1', '1')]);
});

test('IssueCard: свёрнутая секция пишется в store card и переживает новую карточку', async () => {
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
    'секция свёрнута и в новой карточке',
  );
});

test('viewIssue: подключение совпало — описание карточки и currentConn; запрос connections.list идёт через кеш kit', async () => {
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
  assert.equal(callsOf(calls, REQ.connectionsList).length, 1, 'данные раскладки (таб) повторно не запрашиваются');
});

test('viewIssue: подключение карточки сменили или удалили — маршрут возвращается к списку (экран списка, не карточка)', async () => {
  reset();
  const { ctx } = setup(standard());
  ctx.router.go('issue/1');
  ctx.stores.card.set({ connectionId: 'other' });
  const out = await viewIssue(ctx, { connections: [CONN], activeId: 'c1' });
  assert.equal(ctx.router.current.name, 'issues');
  assert.equal(out.Cls, IssueList, 'вместо карточки — описание списка');
  ctx.router.go('issue/1');
  ctx.stores.card.set({ connectionId: 'c1' });
  assert.equal(
    (await viewIssue(ctx, { connections: [], activeId: null })).Cls,
    ConnectionsScreen,
    'подключение удалено',
  );
  assert.equal(ctx.router.current.name, 'connections', 'подключений нет — экран подключений (как у списка)');
});

test('viewIssue: ошибка connections.list — экран с «Назад» и текстом ошибки', async () => {
  reset();
  const { ctx } = setup(standard({ [REQ.connectionsList]: () => Promise.reject(fail('network_error', 'нет связи')) }));
  ctx.router.go('issue/1');
  const failed = await viewIssue(ctx);
  assert.equal(failed.Cls, Notice);
  assert.equal(typeof failed.props.bar, 'function', 'панель с кнопкой «Назад»');
  assert.ok(failed.props.text.includes('нет связи'));
});

test('SidebarLayout: карточка — пока подключение проверяется, в main прежний экран; затем IssueCard, шапка с кнопкой обновления', async () => {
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
  assert.equal(slots.main.querySelector('.view').text, 'list', 'прежний экран виден, пока connections.list не ответил');
  gate.resolve({ connections: [CONN], activeId: 'c1' });
  await pending;
  assert.ok(layout.outlets.main.current instanceof IssueCard);
  assert.equal(layout.outlets.main.current.slotName, 'main');
  assert.deepEqual(ui.get().refreshKeys.main, cardRefreshKeys('c1', '1'));
  await tick();
  assert.ok(layout.header.$('.refresh-btn'));
  assert.equal(slots.main.querySelector('.card-title').text, 'Title 1');
});

test('SidebarLayout: быстрые переходы A (карточка) → B (список): поздний ответ проверки подключения карточку поверх не кладёт', async () => {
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

test('SidebarLayout: уход с карточки — пока новый экран не ответил, в main она же целиком и живая (график, теги, кнопки), затем только новый', async () => {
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
  assert.ok(shown, 'карточка остаётся на экране до ответа');
  assert.equal(shown.querySelector('.card-title').text, 'Title 1');
  assert.ok(shown.querySelector('.graph-slot').querySelector('.sec'), 'график не вынут');
  assert.ok(shown.querySelector('.card-actions'), 'кнопки действий не вынуты');
  assert.equal(layout.outlets.main.current.destroyed, false, 'карточка уничтожается при замене, не при запросе');
  gate.resolve(probe('connections', 'conns'));
  await pending;
  assert.equal(slots.main.querySelector('.card-view'), null);
  assert.equal(slots.main.querySelector('.conns').text, 'connections');
});

test('IssueCard: быстрые переходы по событиям A→B→C до ответа — поздний ответ B не перекрывает C', async () => {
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
  assert.equal(view.$('.event-message').text, 'message a', 'до ответа — предыдущее событие');
  gates[c].resolve(eventOf('c', { eventID: c }));
  await tick();
  assert.equal(view.$('.event-message').text, 'message c');
  gates[b].resolve(eventOf('b', { eventID: b }));
  await tick();
  assert.equal(view.$('.event-message').text, 'message c', 'поздний B не перекрыл C');
  assert.equal(ctx.router.current.params.event, c);
  assert.equal(query.get(keys.event('c1', '1', b)).message, 'message b', 'ответ B — в кеше своего ключа');
});

test('TabLayout: карточка — mainView отдаёт описание, showMain ставит IssueCard; список слева, no-side снят, screens.issue получил ctx и данные раскладки', async () => {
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
  assert.deepEqual(seen, [[true, data]], 'раскладка передала ctx и свои данные connections.list');
  assert.equal(
    callsOf(calls, REQ.connectionsList).length,
    1,
    'свой запрос только у шапки (наблюдатель), раскладка не читает',
  );
  assert.ok(layout.outlets.main.current instanceof IssueCard);
  assert.equal(layout.outlets.main.current.slotName, 'main');
  assert.equal(slots.main.querySelector('.card-title').text, 'Title 1');
  assert.ok(layout.outlets.side.current instanceof IssueList);
  assert.equal(layout.outlets.side.current.slotName, 'side');
  assert.equal(slots.side.querySelectorAll('.issue').length, 2, 'список слева — строки из issues.list');
  assert.ok(!doc.body.classList.contains('no-side'));
  assert.equal(ctx.stores.list.get().selectedId, '1', 'markSelected');
  assert.ok(slots.side.querySelector('.issue').classList.contains('selected'), 'строка отмечена своей подпиской');
  assert.equal(slots.side.querySelectorAll('.selected').length, 1);
  assert.deepEqual(currentConn(ctx), CONN, 'подключение раскладки — из кеша connections.list');
  assert.ok(!doc.body.classList.contains('drawer-open'));
  assert.equal(ctx.stores.card.get().connectionId, 'c1');
  assert.ok(layout.header.$('.refresh-btn'), 'шапка: ключи карточки');

  tabRouter.go('connections');
  await tick();
  const pending = layout.show(tabRouter.current);
  const kept = slots.main.querySelector('.card-view');
  assert.ok(kept, 'до ответа нового экрана — прежняя карточка, живая');
  assert.equal(kept.querySelector('.card-title').text, 'Title 1');
  assert.ok(kept.querySelector('.card-actions'));
  gate.resolve(probe('connections', 'conns'));
  await pending;
  assert.equal(slots.main.querySelector('.card-view'), null);
  tabRouter.mount(() => {});
});
