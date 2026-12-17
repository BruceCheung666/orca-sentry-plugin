import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { REQUESTS } from '../worker/protocol.mjs';
import { FakeNode } from './helpers/fake-dom.mjs';
import { FakeEl, installFakePage } from './helpers/fake-page.mjs';

const { doc, slots } = installFakePage();
// Часовой gcTime списка: таймеры сборки мусора query-core не должны держать процесс теста.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => {
  const timer = realSetTimeout(fn, ms, ...rest);
  if (ms > 1000) {
    timer.unref();
  }
  return timer;
};
// Каталоги переводов в исходниках пустые — t() предупреждает о ключах (и возвращает ключ).
console.warn = () => {};
const toastsEl = new FakeEl('div');
doc.querySelector = (sel) => (sel === '#toasts' ? toastsEl : null);

const { REQ } = await import('../panel/core/transport.js');
Object.assign(REQ, REQUESTS);
const { DEFAULT_FILTERS, cardState, keys, listItems, listState, mapListRows, notifyState, timeoutOf } = await import(
  '../panel/core/queries.js'
);
const { createRouter } = await import('../panel/core/router.js');
const { connState, currentConn } = await import('../panel/core/conn.js');
const { wireEvents } = await import('../panel/shell.js');
const { Header } = await import('../panel/layouts/header.js');
const { actionsFor } = await import('../panel/views/actions.js');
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

// Списки и kit'ы гасятся в конце файла (сначала списки).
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
 * ctx на настоящем kit с подменой транспорта. handlers[имя](вход, номер вызова этого имени) → ответ или throw/Promise.
 * Справочники по умолчанию — проекты и окружения; события воркера — через bus.emit(имя, payload).
 */
function setup(handlers = {}, kitOptions = {}) {
  const calls = [];
  const toasts = [];
  const listeners = new Map();
  const bus = {
    // У window.orca.plugin.on отписки может не быть (ADR 0014 п. 5) — как у Orca, возвращаем undefined.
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

// Подключение панели — из кеша connections.list (currentConn): события и действия сверяют с ним connectionId.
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

test('queries: ключ списка — имя хендлера и вход как у запроса; курсор в ключе нет; префикс подключения находит все списки', () => {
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
  assert.equal(empty.query, '', 'пустой поиск — не «без поля»: воркер подставил бы is:unresolved');
  assert.deepEqual([empty.project, empty.environment], [[], []]);
  assert.deepEqual(keys.issuesOf('c1'), [REQ.issuesList, { connectionId: 'c1' }]);
  assert.deepEqual(keys.projects('c1'), [REQ.projectsList, { connectionId: 'c1' }]);
  assert.deepEqual(keys.environments('c1'), [REQ.environmentsList, { connectionId: 'c1' }]);
  assert.equal(timeoutOf(REQ.issuesList), 20000);
});

test('queries: listItems — id на стыке страниц один раз; mapListRows не трогает строки, которые fn вернула без изменений', () => {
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
  assert.equal(mapped.pages[0].items[0], a, 'неизменённая строка — тот же объект');
  assert.equal(mapped.pages[1].items[1].status, 'resolved');
  assert.equal(mapped.pageParams, data.pageParams);
  assert.equal(
    mapListRows(undefined, (r) => r),
    undefined,
  );
});

test('IssueList: скелет до ответа, затем строки; запрос идёт с фильтрами по умолчанию и таймаутом списка; ключи шапки опубликованы', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup({ [REQ.issuesList]: () => gate.promise });
  const view = show(ctx);
  assert.equal(view.slotName, 'main');
  assert.equal(view.$$('.issue-skel').length, 6, 'скелет до ответа');
  assert.deepEqual(ctx.stores.ui.get().refreshKeys.main, [keys.issuesOf('c1')]);
  gate.resolve(page(['1', '2', '3']));
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
  assert.equal(view.$$('.issue-skel').length, 0);
  assert.equal(view.$('.more-row'), null, 'следующей страницы нет — «Ещё» не показано');
  assert.deepEqual(listCalls(calls), [[REQ.issuesList, keys.issues('c1', DEFAULT_FILTERS).at(1), 20000]]);
  view.destroy();
  assert.deepEqual(ctx.stores.ui.get().refreshKeys.main, [], 'ключи сняты при уходе');
});

test('IssueList: справочники — опции селектов из projects.list/environments.list; сбой справочника — подсказка в title, фильтр не сбрасывается', async () => {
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
    'выбранное значение, которого нет в справочнике, остаётся опцией',
  );
  assert.equal(view.selects.project.title, 'issues.lookupFailed', 'сбой одного справочника — подсказка на обоих');
});

test('IssueList: смена фильтра — прежний список на месте до ответа; запоздавший ответ прежнего ключа ложится в его кеш и не показывается', async () => {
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
  assert.deepEqual(rowIds(view), ['1', '2'], 'до ответа — прежний список (без скелета и без пустого экрана)');
  gates.y.resolve(page(['30', '31']));
  await tick();
  assert.deepEqual(rowIds(view), ['30', '31']);
  gates.x.resolve(page(['20']));
  await tick();
  assert.deepEqual(rowIds(view), ['30', '31'], 'поздний ответ x не перекрыл y');
  assert.deepEqual(
    listItems(query.get(keys.issues('c1', { ...DEFAULT_FILTERS, query: 'x' }))).map((i) => i.id),
    ['20'],
    'ответ x — в кеше своего ключа',
  );
});

test('IssueList: поиск — Enter применяет сразу и один раз, тот же текст запроса не шлёт; select проекта меняет ключ', async () => {
  reset();
  const { ctx, calls } = setup();
  const view = show(ctx);
  await tick();
  const search = view.$('.search').children.at(-1);
  search.value = '  level:error ';
  search.emit('keydown', { key: 'Enter', preventDefault() {} });
  await tick();
  assert.equal(ctx.stores.list.get().filters.query, 'level:error', 'обрезан и записан в store');
  assert.equal(listCalls(calls).length, 2);
  search.emit('keydown', { key: 'Enter', preventDefault() {} });
  await tick();
  assert.equal(listCalls(calls).length, 2, 'тот же поиск — запроса нет');
  view.selects.project.value = '7';
  view.selects.project.emit('change');
  await tick();
  assert.deepEqual(listCalls(calls).at(-1)[1].project, ['7']);
  view.destroy();
});

test('IssueList: «Ещё» — следующая страница по курсору склеивается, id на стыке не дублируется, кнопка блокируется на время запроса', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup({
    [REQ.issuesList]: ({ cursor }) => (cursor ? gate.promise : page(['1', '2', '3'], { cursor: 'p2' })),
  });
  const view = show(ctx);
  await tick();
  const more = view.$('.more-row');
  assert.ok(more, 'есть следующая страница — «Ещё»');
  more.children[0].emit('click');
  await tick();
  assert.equal(more.children[0].disabled, true, 'на время запроса кнопка недоступна');
  more.children[0].emit('click');
  await tick();
  assert.equal(listCalls(calls).filter((c) => c[1].cursor).length, 1, 'повторный клик запроса не плодит');
  assert.deepEqual(listCalls(calls).at(-1)[1].cursor, 'p2');
  gate.resolve(page(['3', '4']));
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2', '3', '4'], 'страница доклеена, дубль 3 один раз');
  assert.equal(view.$('.more-row'), null, 'страниц больше нет');
});

test('IssueList: ошибка «Ещё» — список остаётся, один тост, кнопка снова доступна', async () => {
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
  assert.deepEqual(rowIds(view), ['1', '2'], 'прежние строки на месте');
  assert.deepEqual(toasts, [['[sentry_unavailable] down', 'error']]);
  assert.equal(view.$('.more-row').children[0].disabled, false);
});

test('IssueList: смена фильтра во время «Ещё» — страница старого ключа в новый список не доклеивается', async () => {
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
  assert.deepEqual(rowIds(view), ['50'], 'ответ «Ещё» прежнего ключа не доклеился');
  assert.deepEqual(
    listItems(query.get(keys.issues('c1', DEFAULT_FILTERS))).map((i) => i.id),
    ['1', '2', '9'],
    'он лёг в кеш прежнего ключа',
  );
});

test('IssueList: ошибка первого запроса — экран ошибки с «Повторить» (и подсказкой scopes на 403); повтор перечитывает', async () => {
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
  assert.ok(view.$('.hint'), 'подсказка про scopes');
  view.$('.empty').querySelector('.btn').emit('click');
  await tick();
  assert.equal(listCalls(calls).length, 2);
  assert.deepEqual(rowIds(view), ['1']);
});

test('IssueList: ошибка повторного запроса при данных — старый список остаётся, один тост (не на каждую перерисовку)', async () => {
  reset();
  const { ctx, toasts, query } = setup({
    [REQ.issuesList]: (_input, n) => {
      if (n > 1) {
        throw fail('network_error', 'down');
      }
      return page(['1', '2']);
    },
  });
  const view = show(ctx);
  await tick();
  await ctx.query.refetch(keys.issuesOf('c1'));
  await tick();
  assert.deepEqual(rowIds(view), ['1', '2'], 'старый список остался');
  assert.equal(view.$$('.empty').length, 0, 'экрана ошибки нет');
  assert.deepEqual(toasts, [['[network_error] down', 'error']]);
  query.set(keys.issuesOf('c1'), (old) => mapListRows(old, (r) => (r.id === '2' ? { ...r, hasSeen: true } : r)));
  await tick();
  assert.equal(toasts.length, 1, 'правка кеша не повторяет тост');
});

test('IssueList: пустой список — сообщение; пустой ответ после непустого заменяет строки', async () => {
  reset();
  const { ctx } = setup({ [REQ.issuesList]: ({ query: q }) => (q === 'none' ? page([]) : page(['1'])) });
  const view = show(ctx);
  await tick();
  assert.deepEqual(rowIds(view), ['1']);
  setFilters(ctx, { query: 'none' });
  await tick();
  assert.deepEqual(rowIds(view), []);
  assert.ok(view.$('.empty'), 'сообщение «пусто»');
});

test('IssueList: действие над issue меняет только свою строку — остальные узлы остаются теми же (фокус и выделение целы)', async () => {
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
  assert.notEqual(after[1], before[1], 'изменённая строка — новый узел на том же месте');
  assert.equal(after[1].cls.includes('closed'), true, 'решённая — зачёркнута');
  assert.deepEqual(rowIds(view), ['1', '2', '3']);
});

test('IssueList: клик по строке — selectedId и прокрутка в store list, маршрут issue, подключение карточки; «Назад» — кеш без запроса, прокрутка и выбор вернулись', async () => {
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
  assert.equal(view.$('.issue').classList.contains('selected'), true, 'строка отмечена');
  assert.equal(view.$$('.selected').length, 1);

  view.destroy();
  slots.main.replaceChildren();
  slots.main.scrollTop = 0;
  ctx.router.back();
  const back = show(ctx);
  assert.deepEqual(rowIds(back), ['1', '2', '3'], 'список из кеша сразу, без скелета');
  assert.equal(slots.main.scrollTop, 240, 'прокрутка восстановлена');
  assert.equal(back.$('.selected').attrs['data-id'], '1');
  await tick();
  assert.equal(listCalls(calls).length, 1, 'свежий кеш (staleTime) — перезагрузки нет');
});

test('IssueList: уход со списка сохраняет прокрутку слота в store (track при destroy)', async () => {
  reset();
  const { ctx } = setup();
  const view = show(ctx);
  await tick();
  slots.main.scrollTop = 77;
  view.destroy();
  assert.equal(ctx.stores.list.get().scroll, 77);
});

test('IssueList: другое подключение — фильтры, выбор, прокрутка и счётчик «N new» сброшены; то же подключение — сохранены', async () => {
  reset();
  const { ctx } = setup();
  ctx.stores.list.set({ connectionId: 'c1', selectedId: '2', scroll: 50, filters: { ...DEFAULT_FILTERS, query: 'q' } });
  ctx.stores.notify.set({ unseen: 3 });
  show(ctx, 'c1').destroy();
  assert.deepEqual(
    [ctx.stores.list.get().selectedId, ctx.stores.list.get().filters.query, ctx.stores.notify.get().unseen],
    ['2', 'q', 3],
    'то же подключение — как было',
  );
  show(ctx, 'c2').destroy();
  const s = ctx.stores.list.get();
  assert.deepEqual(
    [s.connectionId, s.selectedId, s.scroll, s.filters.query, ctx.stores.notify.get().unseen],
    ['c2', null, 0, 'is:unresolved', 0],
  );
});

test('IssueList: гонка подключений — ответы c1 и c2 в разном порядке, показан список текущего; ключи разные', async () => {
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

test('IssueList: кнопка шапки — крутится по запросам списка, клик перечитывает активный список (refreshKeys)', async () => {
  reset();
  const gate = deferred();
  const { ctx, calls } = setup({ [REQ.issuesList]: (_i, n) => (n === 1 ? page(['1']) : gate.promise) });
  const header = new Header(ctx, { tools: () => null }).mount(slots.header);
  show(ctx);
  await tick();
  assert.ok(header.$('.refresh-btn'), 'ключи списка → кнопка');
  assert.equal(header.$('.spin'), null);
  header.$('.refresh-btn').emit('click');
  await tick();
  assert.equal(listCalls(calls).length, 2, 'клик — перезапрос');
  assert.ok(header.$('.spin'), 'пока запрос идёт — крутится');
  gate.resolve(page(['1', '2']));
  await tick();
  assert.equal(header.$('.spin'), null);
});

test('IssueList: «N new» — клик перезапрашивает списки подключения (invalidate), счётчик сбрасывается свежей загрузкой', async () => {
  reset();
  const { ctx, calls } = setup({
    [REQ.issuesList]: (_i, n) => page(n === 1 ? ['1'] : ['9', '1']),
  });
  ctx.stores.list.set({ connectionId: 'c1' }); // то же подключение — счётчик при монтировании не сбрасывается
  ctx.stores.notify.set({ unseen: 2 });
  const view = show(ctx);
  const badge = view.$('.badge');
  assert.ok(badge, 'бейдж «N new» нарисован баром');
  await tick();
  assert.equal(ctx.stores.notify.get().unseen, 0, 'первая загрузка списка учла «N new»');
  assert.equal(listCalls(calls).length, 1);
  badge.emit('click');
  await tick();
  assert.equal(listCalls(calls).length, 2, 'клик по бейджу — перезапрос активного списка');
  assert.deepEqual(rowIds(view), ['9', '1']);
});

test('IssueList: свежая загрузка при открытом списке тоже сбрасывает «N new»; показ кеша при монтировании — нет', async () => {
  reset();
  const { ctx } = setup();
  ctx.stores.list.set({ connectionId: 'c1' });
  show(ctx);
  await tick();
  ctx.stores.notify.set({ unseen: 4 }); // пришло от поллера, пока список открыт
  await ctx.query.refetch(keys.issuesOf('c1'));
  await tick();
  assert.equal(ctx.stores.notify.get().unseen, 0);
  ctx.stores.notify.set({ unseen: 4 });
  show(ctx); // кеш свежий (staleTime) — данных новее нет
  await tick();
  assert.equal(ctx.stores.notify.get().unseen, 4, 'кеш при монтировании «N new» не сбрасывает');
});

test('issues.changed через kit.onEvent: чужие правки подменяют поля действий в строках списка; свои id и занятые пропускаются', async () => {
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
  assert.equal(view.$$('.issue')[1].cls.includes('closed'), true, 'строка 2 обновлена');
  assert.equal(view.$$('.issue')[0].cls.includes('closed'), false);
  const listBefore = calls.filter((c) => c[0] === REQ.issuesList).length;
  bus.emit('issues.changed', { fresh: 2, checkedAt: 5 });
  bus.emit('issues.changed', { ids: ['3'], connectionId: 'other' });
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 1, 'поллер и чужое подключение — без чтения');
  assert.equal(calls.filter((c) => c[0] === REQ.issuesList).length, listBefore, 'поллер список не перезапрашивает');
  assert.deepEqual(ctx.stores.notify.get(), { checkedAt: 5, unseen: 2 }, '{ fresh } меняет только store notify');

  actionsFor(ctx).resolve(['3'], null, 'c1'); // зависает: id занят, и событие с ним пропускается
  await tick();
  bus.emit('issues.changed', { ids: ['3'], connectionId: 'c1' });
  bus.emit('issues.changed', { ids: ['3'], connectionId: 'c1' });
  await tick();
  assert.equal(calls.filter((c) => c[0] === REQ.issuesGet).length, 1, 'пока по id идёт действие — не читается');
});

test('viewIssues: описание списка для подключения; нет подключений — экран подключений; ошибка connections.list — «Повторить»', async () => {
  reset();
  const { ctx } = setup({ [REQ.connectionsList]: () => ({ connections: [CONN], activeId: 'c1' }) });
  const out = await viewIssues(ctx);
  assert.deepEqual([out.Cls, out.props], [IssueList, { connectionId: 'c1' }]);
  assert.deepEqual(currentConn(ctx), CONN);
  const fresh = await viewIssues(ctx, { connections: [CONN], activeId: 'c1' });
  assert.equal(fresh.props.connectionId, 'c1', 'данные раскладки (таб) принимаются как есть');

  const broken = setup({ [REQ.connectionsList]: () => Promise.reject(fail('network_error', 'нет связи')) });
  const failed = await viewIssues(broken.ctx);
  assert.equal(failed.Cls, Notice);
  assert.ok(failed.props.text.includes('нет связи'));
  assert.equal(typeof failed.props.retry, 'function', '«Повторить» перерисовывает экран маршрута');
});

test('«N new»: правки кеша (действие, откат, issues.changed со строками и без) счётчик не сбрасывают; настоящая загрузка — сбрасывает', async () => {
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
  await actionsFor(ctx).resolve(['1'], null, 'c1'); // оптимистичная правка и onSuccess
  await actionsFor(ctx).resolve(['3'], null, 'c1'); // правка и откат
  bus.emit('issues.changed', { ids: ['2'], connectionId: 'c1' }); // чужая правка строки
  bus.emit('issues.changed', { ids: ['999'], connectionId: 'c1' }); // без копий — кеш не трогается
  await tick(40);
  assert.equal(ctx.stores.notify.get().unseen, 3, 'правки кеша — не загрузка списка');
  assert.equal(
    query.client.getQueryState(keys.issues('c1', DEFAULT_FILTERS)).dataUpdatedAt,
    loadedAt,
    'время загрузки списка сохранено (focus-рефреш не считает его свежее)',
  );
  await ctx.query.refetch(keys.issuesOf('c1'));
  await tick();
  assert.equal(ctx.stores.notify.get().unseen, 0, 'настоящая загрузка сбрасывает');
});

test('IssueList: focus окна и показ панели — свежий кеш (< 15 с) не перезапрашивается, устаревший перезапрашивается, скрытая панель — нет', async () => {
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
  assert.equal(listCalls(calls).length, 1, 'кеш свежий — запроса нет');
  const realNow = Date.now;
  Date.now = () => realNow() + 20000;
  try {
    page.visibilityState = 'hidden';
    page.emit('visibilitychange');
    await tick();
    assert.equal(listCalls(calls).length, 1, 'панель скрыта — запроса нет');
    page.visibilityState = 'visible';
    page.emit('visibilitychange');
    await tick();
    assert.equal(listCalls(calls).length, 2, 'кеш устарел — панель показана, список перезапрошен');
    win.emit('focus');
    await tick();
    assert.equal(listCalls(calls).length, 2, 'только что обновлён — повторного запроса нет');
  } finally {
    Date.now = realNow;
  }
});
