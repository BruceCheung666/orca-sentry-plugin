import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQueryKit, retryByCode } from '../kit/panel/query.js';
import { FakeNode } from './helpers/fake-dom.mjs';

// Сбои слушателей/обработчиков уходят в reportError (в Node без него — отложенный throw, который уронил бы прогон).
const reported = [];
globalThis.reportError = (e) => reported.push(e);

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const codeOf = (e) => /^\[(\w+)\]/.exec(e?.message ?? '')?.[1];
const fail = (code) => Object.assign(new Error(`[${code}] boom`), { code });

/** Kit на фейковом request: calls — все обращения к «воркеру», handlers — ответы по имени. */
function setup(t, handlers, opts = {}) {
  const calls = [];
  const request = async (name, input, timeoutMs) => {
    calls.push([name, input, timeoutMs]);
    return handlers[name](input, calls.filter((c) => c[0] === name).length);
  };
  const kit = createQueryKit({ request, focus: false, ...opts });
  const o = kit.client.getDefaultOptions();
  kit.client.setDefaultOptions({ ...o, queries: { ...o.queries, retryDelay: 0 } });
  t.after(() => kit.destroy());
  return { kit, calls };
}

test('query: одинаковые ключи — один запрос, оба наблюдателя получают данные', async (t) => {
  const { kit, calls } = setup(t, { 'issues.get': (i) => ({ id: i.id }) });
  const seen = [];
  const key = ['issues.get', { connectionId: 'c', id: '1' }];
  const a = kit.observe({ key }, (r) => seen.push(['a', r.status]));
  const b = kit.observe({ key }, (r) => seen.push(['b', r.status]));
  assert.deepEqual(seen, [], 'слушатель не зовётся синхронно');
  assert.equal(a.result.status, 'pending');
  assert.equal(a.result.fetching, true);
  await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['issues.get', { connectionId: 'c', id: '1' }, undefined]);
  assert.deepEqual(a.result.data, { id: '1' });
  assert.equal(b.result.status, 'success');
  assert.ok(a.result.updatedAt > 0);
  assert.deepEqual([...new Set(seen.map((s) => s[0]))].sort(), ['a', 'b']);
  assert.ok(seen.every(([, s]) => s === 'success' || s === 'pending'));
  assert.equal(seen.at(-1)[1], 'success');
});

test('query: timeoutOf уходит третьим аргументом request', async (t) => {
  const { kit, calls } = setup(t, { slow: () => 1 }, { timeoutOf: (n) => (n === 'slow' ? 90000 : undefined) });
  kit.observe({ key: ['slow', {}] }, () => {});
  await tick();
  assert.equal(calls[0][2], 90000);
});

test('query: коды 4xx/авторизации/лимита не повторяются, сетевые — один раз', async (t) => {
  const retry = retryByCode({ codeOf, codes: ['network_error', 'sentry_unavailable', 'timeout'], max: 1 });
  const counts = {};
  const { kit } = setup(
    t,
    new Proxy(
      {},
      {
        get: (_, code) => () => {
          counts[code] = (counts[code] ?? 0) + 1;
          throw fail(code);
        },
      },
    ),
    { retry },
  );
  const codes = [
    'sentry_unauthorized',
    'sentry_forbidden',
    'sentry_not_found',
    'invalid_input',
    'sentry_rate_limited',
    'network_error',
    'timeout',
  ];
  for (const code of codes) {
    kit.observe({ key: [code, {}] }, () => {});
  }
  await tick(40);
  assert.deepEqual(counts, {
    sentry_unauthorized: 1,
    sentry_forbidden: 1,
    sentry_not_found: 1,
    invalid_input: 1,
    sentry_rate_limited: 1,
    network_error: 2,
    timeout: 2,
  });
});

test('retryByCode: max ограничивает число повторов, ошибка без кода не повторяется', () => {
  const retry = retryByCode({ codeOf, codes: ['timeout'], max: 2 });
  assert.equal(retry(0, fail('timeout')), true);
  assert.equal(retry(1, fail('timeout')), true);
  assert.equal(retry(2, fail('timeout')), false);
  assert.equal(retry(0, new Error('no code')), false);
});

test('query: ошибка отдаётся в result.error; повторный refetch после ошибки работает', async (t) => {
  let n = 0;
  const { kit } = setup(t, {
    x: () => {
      if (++n === 1) {
        throw fail('sentry_not_found');
      }
      return 'ok';
    },
  });
  const h = kit.observe({ key: ['x', {}] }, () => {});
  await tick();
  assert.equal(h.result.status, 'error');
  assert.equal(codeOf(h.result.error), 'sentry_not_found');
  const r = await h.refetch();
  assert.equal(r.status, 'success');
  assert.equal(r.data, 'ok');
});

test('query: invalidate перезапрашивает активный запрос, неактивный только помечает stale', async (t) => {
  let n = 0;
  const { kit, calls } = setup(t, { 'issues.get': () => ({ n: ++n }), 'issues.list': () => ({ n: ++n }) });
  const live = kit.observe({ key: ['issues.get', { connectionId: 'c', id: '1' }] }, () => {});
  const idle = kit.observe({ key: ['issues.get', { connectionId: 'c', id: '2' }] }, () => {});
  await tick();
  idle.destroy();
  assert.equal(calls.length, 2);
  await kit.invalidate(['issues.get', { connectionId: 'c' }]);
  assert.equal(calls.length, 3, 'перезапрошен только активный');
  assert.equal(live.result.data.n, 3);
  assert.equal(kit.client.getQueryState(['issues.get', { connectionId: 'c', id: '2' }]).isInvalidated, true);
  await kit.invalidate();
  assert.equal(calls.length, 3, 'без префиксов — ничего');
});

test('query: refetch — активные по префиксу; параллельный refetch не плодит запросы', async (t) => {
  let n = 0;
  const { kit, calls } = setup(t, {
    a: async () => {
      await tick(10);
      return ++n;
    },
  });
  const h = kit.observe({ key: ['a', { id: 1 }], staleTime: Infinity }, () => {});
  await tick(30);
  await Promise.all([kit.refetch(['a']), h.refetch(), kit.refetch(['a', { id: 1 }])]);
  assert.equal(calls.length, 2, 'три refetch подряд — один запрос');
  assert.equal(h.result.data, 2);
});

test('query: staleTime — свежие данные не перезапрашиваются новым наблюдателем; enabled: false не запрашивает', async (t) => {
  const { kit, calls } = setup(t, { a: () => 1 });
  kit.observe({ key: ['a', {}], staleTime: Infinity }, () => {});
  await tick();
  kit.observe({ key: ['a', {}], staleTime: Infinity }, () => {});
  await tick();
  assert.equal(calls.length, 1);
  const off = kit.observe({ key: ['a', { id: 9 }], enabled: false }, () => {});
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(off.result.fetching, false);
});

test('query: setKey переключает запрос; keepPrevious держит прежние данные до прихода новых', async (t) => {
  const { kit, calls } = setup(t, {
    a: async ({ id }) => {
      await tick(10);
      return { id };
    },
  });
  const h = kit.observe({ key: ['a', { id: 1 }], keepPrevious: true }, () => {});
  await tick(30);
  h.setKey(['a', { id: 2 }]);
  assert.deepEqual(h.result.data, { id: 1 }, 'прежние данные на время загрузки');
  assert.equal(h.result.fetching, true);
  await tick(30);
  assert.deepEqual(h.result.data, { id: 2 });
  assert.deepEqual(
    calls.map((c) => c[1].id),
    [1, 2],
  );
});

test('query: get/set — updater получает только существующие данные, префикс обновляет все совпавшие', async (t) => {
  const { kit } = setup(t, { l: ({ q }) => ({ rows: [q] }) });
  await kit.fetch(['l', { c: 'a', q: 1 }]);
  await kit.fetch(['l', { c: 'a', q: 2 }]);
  await kit.fetch(['l', { c: 'b', q: 3 }]);
  const seen = [];
  kit.set(['l', { c: 'a' }], (old) => {
    seen.push(old);
    return { rows: [...old.rows, 'x'] };
  });
  assert.deepEqual(kit.get(['l', { c: 'a', q: 1 }]), { rows: [1, 'x'] });
  assert.deepEqual(kit.get(['l', { c: 'b', q: 3 }]), { rows: [3] });
  assert.equal(seen.length, 2);
  kit.set(['l', { c: 'zzz' }], () => assert.fail('нет данных — нет вызова'));
  assert.equal(kit.get(['nope', {}]), undefined);
});

test('query: fetch отдаёт свежий кеш без запроса', async (t) => {
  const { kit, calls } = setup(t, { a: () => 1 }, { defaults: { staleTime: 60000 } });
  await kit.fetch(['a', {}]);
  await kit.fetch(['a', {}]);
  assert.equal(calls.length, 1);
  await kit.fetch(['a', {}], { staleTime: 0 });
  assert.equal(calls.length, 2);
});

test('query: observeInfinite — страницы по курсору, hasNext, fetchNext, смена ключа начинает с первой', async (t) => {
  const pages = { undefined: { rows: [1, 2], next: 'p2' }, p2: { rows: [3], next: null } };
  const { kit, calls } = setup(t, { 'issues.list': (i) => pages[i.cursor] });
  const h = kit.observeInfinite(
    { key: ['issues.list', { q: 'x' }], cursorField: 'cursor', next: (p) => p.next },
    () => {},
  );
  await tick();
  assert.deepEqual(h.result.data.pages, [pages.undefined]);
  assert.equal(h.hasNext, true);
  assert.deepEqual(calls[0][1], { q: 'x' }, 'первая страница — без курсора');
  await Promise.all([h.fetchNext(), h.fetchNext()]);
  assert.deepEqual(calls[1][1], { q: 'x', cursor: 'p2' });
  assert.equal(calls.length, 2, 'двойной fetchNext — один запрос');
  assert.equal(h.hasNext, false);
  assert.equal(h.result.data.pages.length, 2);
  h.setKey(['issues.list', { q: 'y' }]);
  await tick();
  assert.deepEqual(calls[2][1], { q: 'y' }, 'новые фильтры — без старого курсора');
  assert.equal(h.result.data.pages.length, 1);
});

test('mutation: request с vars, колбэки получают kit, откат по onError, retry — никогда', async (t) => {
  const log = [];
  let n = 0;
  const { kit, calls } = setup(
    t,
    {
      'issues.update': (v) => {
        if (++n === 1) {
          throw fail('network_error');
        }
        return { updated: v.ids };
      },
    },
    { retry: () => true },
  );
  const m = kit.mutation({
    name: 'issues.update',
    meta: { ids: ['1'] },
    onMutate: (vars, k) => {
      log.push(['mutate', vars, k === kit]);
      return { snap: 1 };
    },
    onSuccess: (data, vars, rb, k) => log.push(['success', data, vars, rb, k === kit]),
    onError: (e, vars, rb, k) => log.push(['error', codeOf(e), vars, rb, k === kit]),
    onSettled: (data, e, _vars, rb, k) => log.push(['settled', data, codeOf(e), rb, k === kit]),
  });
  assert.equal(m.result.status, 'idle');
  await assert.rejects(m.mutate({ ids: ['1'] }), /boom/);
  assert.equal(m.result.status, 'error');
  assert.equal(calls.length, 1, 'мутация не повторяется даже при retry-политике запросов');
  await m.mutate({ ids: ['1'] });
  assert.equal(m.result.status, 'success');
  m.reset();
  assert.equal(m.result.status, 'idle');
  assert.deepEqual(log, [
    ['mutate', { ids: ['1'] }, true],
    ['error', 'network_error', { ids: ['1'] }, { snap: 1 }, true],
    ['settled', undefined, 'network_error', { snap: 1 }, true],
    ['mutate', { ids: ['1'] }, true],
    ['success', { updated: ['1'] }, { ids: ['1'] }, { snap: 1 }, true],
    ['settled', { updated: ['1'] }, undefined, { snap: 1 }, true],
  ]);
});

test('mutation: destroy отвязывает наблюдателя, но идущая мутация доходит до своих колбэков', async (t) => {
  const done = [];
  const { kit } = setup(t, {
    a: async () => {
      await tick(10);
      return 'r';
    },
  });
  const m = kit.mutation({ name: 'a', onSuccess: (d) => done.push(d) });
  const p = m.mutate({});
  m.destroy();
  m.destroy();
  await p;
  assert.deepEqual(done, ['r']);
});

test('fetching/mutating: считают идущие запросы и мутации по префиксам и meta; отписка работает', async (t) => {
  const { kit } = setup(t, {
    'issues.get': async () => {
      await tick(20);
      return 1;
    },
    'issues.update': async () => {
      await tick(20);
      return 1;
    },
  });
  const f = [];
  const m = [];
  const offF = kit.fetching([['issues.get', { id: '1' }], ['x']], (n) => f.push(n));
  const offM = kit.mutating({ name: 'issues.update', match: (meta) => meta.ids.includes('1') }, (n) => m.push(n));
  const other = kit.mutation({ name: 'issues.update', meta: { ids: ['2'] } });
  const mine = kit.mutation({ name: 'issues.update', meta: { ids: ['1', '3'] } });
  kit.observe({ key: ['issues.get', { id: '1' }] }, () => {});
  kit.observe({ key: ['issues.get', { id: '2' }] }, () => {});
  const p = [other.mutate({}), mine.mutate({})];
  await tick(60);
  await Promise.all(p);
  assert.deepEqual(f, [1, 0], 'первое значение — состояние на момент доставки, затем конец; запрос id 2 не считается');
  assert.deepEqual(m, [1, 0], 'только мутация с ids ∋ 1');
  offF();
  offM();
  kit.observe({ key: ['issues.get', { id: '1' }], staleTime: 0 }, () => {}).refetch();
  await tick(40);
  assert.deepEqual(f, [1, 0]);
  const idle = [];
  kit.fetching([['nothing']], (n) => idle.push(n));
  await tick();
  assert.deepEqual(idle, [0], 'подписка без активности получает 0 один раз, асинхронно');
});

test('invalidateOn/onEvent: событие воркера → инвалидация/обработчик; отписка и destroy снимают привязку', async (t) => {
  const handlers = new Map();
  const on = (name, fn) => {
    handlers.set(name, fn);
    return undefined; // у Orca отписки может не быть
  };
  const { kit, calls } = setup(t, { 'connections.list': () => [] }, { on });
  kit.observe({ key: ['connections.list', {}], staleTime: Infinity }, () => {});
  await tick();
  const off = kit.invalidateOn('connections.changed', (p) => (p?.skip ? null : [['connections.list']]));
  handlers.get('connections.changed')({ skip: true });
  await tick();
  assert.equal(calls.length, 1, 'null — ничего');
  handlers.get('connections.changed')({});
  await tick();
  assert.equal(calls.length, 2);
  off();
  handlers.get('connections.changed')({});
  await tick();
  assert.equal(calls.length, 2, 'после отписки — тишина, хотя Orca отписку не знает');

  const got = [];
  kit.onEvent('issues.changed', async (p, k) => {
    got.push([p, k === kit]);
    throw new Error('handler failed');
  });
  handlers.get('issues.changed')({ ids: ['1'] });
  await tick();
  assert.deepEqual(got, [[{ ids: ['1'] }, true]]);
  assert.equal(reported.at(-1)?.message, 'handler failed', 'ошибка обработчика не пропала, но и не вылетела наружу');
  kit.destroy();
  handlers.get('issues.changed')({ ids: ['2'] });
  assert.equal(got.length, 1, 'destroy снимает привязки');
});

test('focus: focus окна и показ документа будят stale-запросы с refetchOnFocus; blur и hidden — нет; destroy снимает слушатели', async (t) => {
  const win = new FakeNode('window');
  const doc = Object.assign(new FakeNode('document'), { visibilityState: 'visible' });
  const { kit, calls } = setup(t, { l: () => 1 }, { focus: { window: win, document: doc } });
  kit.observe({ key: ['l', {}], refetchOnFocus: true, staleTime: 0 }, () => {});
  kit.observe({ key: ['card', {}], staleTime: 0 }, () => {});
  await tick();
  const base = calls.length;
  win.emit('blur');
  await tick();
  assert.equal(calls.length, base, 'blur ничего не делает');
  win.emit('focus');
  await tick();
  assert.deepEqual(
    calls.slice(base).map((c) => c[0]),
    ['l'],
    'карточка без refetchOnFocus не обновляется',
  );
  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange');
  await tick();
  assert.equal(calls.length, base + 1, 'скрытие — не повод обновляться');
  doc.visibilityState = 'visible';
  doc.emit('visibilitychange');
  await tick();
  assert.equal(calls.length, base + 2, 'показ документа — обновление');
  kit.destroy();
  assert.equal(win.listeners.length + doc.listeners.length, 0);
});

test('focus: freshness — запрос в пределах staleTime по focus не перезапрашивается', async (t) => {
  const win = new FakeNode('window');
  const doc = Object.assign(new FakeNode('document'), { visibilityState: 'visible' });
  const { kit, calls } = setup(t, { l: () => 1 }, { focus: { window: win, document: doc } });
  kit.observe({ key: ['l', {}], refetchOnFocus: true, staleTime: 15000 }, () => {});
  await tick();
  win.emit('focus');
  await tick();
  assert.equal(calls.length, 1);
});

test('destroy: идемпотентен, снимает focus-слушатели и очищает кеш', async (t) => {
  const win = new FakeNode('window');
  const doc = Object.assign(new FakeNode('document'), { visibilityState: 'visible' });
  const { kit } = setup(t, { a: () => 1 }, { focus: { window: win, document: doc } });
  assert.ok(win.listeners.length > 0, 'слушатели поставлены при создании');
  await kit.fetch(['a', {}]);
  kit.destroy();
  kit.destroy();
  assert.equal(win.listeners.length + doc.listeners.length, 0);
  assert.equal(kit.get(['a', {}]), undefined);
});

test('focus: false — слушателей окна нет (Node)', (t) => {
  const { kit } = setup(t, {});
  assert.ok(kit.client);
});

test('listener: исключение первого слушателя не лишает второго значения и уходит в reportError и логгер', async (t) => {
  const debug = [];
  const { kit } = setup(t, { a: () => 1 }, { log: { debug: (...a) => debug.push(a[0]) } });
  const boom = new Error('render failed');
  const got = [];
  reported.length = 0;
  kit.observe({ key: ['a', {}] }, () => {
    throw boom;
  });
  kit.observe({ key: ['a', {}] }, (r) => got.push(r.status));
  await tick();
  assert.ok(got.includes('success'), 'второй слушатель получил значение');
  assert.ok(reported.includes(boom));
  assert.ok(debug.includes('query listener failed'));
});

test('fetching/mutating: сбой слушателя и match не рвёт уведомления; match с чужим meta даёт «не мой»', async (t) => {
  const { kit } = setup(t, {
    a: async () => {
      await tick(10);
      return 1;
    },
    m: async () => {
      await tick(10);
      return 1;
    },
  });
  const ok = [];
  const m = [];
  reported.length = 0;
  kit.fetching([['a']], () => {
    throw new Error('spinner failed');
  });
  kit.fetching([['a']], (n) => ok.push(n));
  kit.mutating({ name: 'm', match: (meta) => meta.ids.includes('1') }, (n) => m.push(n));
  kit.observe({ key: ['a', {}] }, () => {});
  const foreign = kit.mutation({ name: 'm', meta: {} });
  const mine = kit.mutation({ name: 'm', meta: { ids: ['1'] } });
  await Promise.all([foreign.mutate({}), mine.mutate({})]);
  await tick(30);
  assert.ok(ok.includes(1) && ok.at(-1) === 0, 'второй слушатель fetching получил значения');
  assert.ok(m.includes(1) && m.at(-1) === 0, 'meta без ids (TypeError в match) не сломал подсчёт чужой мутации');
  assert.ok(reported.some((e) => e.message === 'spinner failed'));
  assert.ok(
    reported.some((e) => e instanceof TypeError),
    'сбой match виден',
  );
});

test('invalidateOn: сбой map ловится и уходит в reportError, привязка остаётся рабочей', async (t) => {
  const handlers = new Map();
  const { kit } = setup(t, { a: () => 1 }, { on: (n, fn) => handlers.set(n, fn) && undefined });
  let bad = true;
  kit.invalidateOn('e', () => {
    if (bad) {
      throw new Error('map failed');
    }
    return [['a']];
  });
  reported.length = 0;
  handlers.get('e')({});
  assert.equal(reported.at(-1).message, 'map failed');
  bad = false;
  handlers.get('e')({});
});

test('observe: destroy handle в полёте — слушатель молчит при ответе, а ответ ложится в кеш', async (t) => {
  const { kit } = setup(t, {
    a: async () => {
      await tick(20);
      return 'late';
    },
  });
  const seen = [];
  const h = kit.observe({ key: ['a', {}] }, (r) => seen.push(r.status));
  await tick(2);
  h.destroy();
  h.destroy();
  await tick(50);
  assert.deepEqual(seen, ['pending'], 'после destroy слушатель молчит: только начальное pending до него');
  assert.equal(kit.get(['a', {}]), 'late');
});

test('focus: два kit — destroy первого не снимает слушатели второго; destroy второго снимает', async (t) => {
  const mk = () => ({
    win: new FakeNode('window'),
    doc: Object.assign(new FakeNode('document'), { visibilityState: 'visible' }),
  });
  const a = mk();
  const b = mk();
  const first = setup(t, { l: () => 1 }, { focus: { window: a.win, document: a.doc } });
  const second = setup(t, { l: () => 1 }, { focus: { window: b.win, document: b.doc } });
  second.kit.observe({ key: ['l', {}], refetchOnFocus: true, staleTime: 0 }, () => {});
  await tick();
  first.kit.destroy();
  assert.equal(b.win.listeners.length + b.doc.listeners.length > 0, true, 'слушатели второго живы');
  b.win.emit('focus');
  await tick();
  assert.equal(second.calls.length, 2, 'фокус по-прежнему будит запросы второго kit');
  second.kit.destroy();
  assert.equal(b.win.listeners.length + b.doc.listeners.length, 0);
});
