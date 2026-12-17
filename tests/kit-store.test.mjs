import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore, isSerializable } from '../kit/panel/store.js';

// Сбои слушателей уходят в reportError (в Node без него — отложенный throw, который уронил бы прогон).
const reported = [];
globalThis.reportError = (e) => reported.push(e);

const make = (init = { a: 1, b: { x: 1 }, list: [] }, opts = { name: 't' }) => createStore(init, opts);

test('store: get/set — патч сливается поверхностно, функция получает текущее состояние', () => {
  const s = make();
  s.set({ a: 2 });
  assert.deepEqual(s.get(), { a: 2, b: { x: 1 }, list: [] });
  s.set((st) => ({ a: st.a + 1 }));
  assert.equal(s.get().a, 3);
  assert.equal(s.name, 't');
});

test('store: set без изменений (все поля Object.is-равны) не будит слушателей и не меняет ссылку', () => {
  const s = make();
  const calls = [];
  s.subscribe((...args) => calls.push(args));
  const before = s.get();
  s.set({ a: 1 });
  s.set({ b: before.b });
  s.set({});
  assert.equal(calls.length, 0);
  assert.equal(s.get(), before);
});

test('store: subscribe получает (state, prev, name), по умолчанию имя действия — set; отписка работает', () => {
  const s = make();
  const calls = [];
  const off = s.subscribe((state, prev, name) => calls.push([state.a, prev.a, name]));
  s.set({ a: 2 });
  s.set({ a: 3 }, 'list/filters');
  off();
  s.set({ a: 4 });
  assert.deepEqual(calls, [
    [2, 1, 'set'],
    [3, 2, 'list/filters'],
  ]);
});

test('store: слушатель, отписанный соседом во время рассылки, не вызывается', () => {
  const s = make();
  const calls = [];
  let offB = () => {};
  s.subscribe(() => {
    calls.push('a');
    offB();
  });
  offB = s.subscribe(() => calls.push('b'));
  s.set({ a: 2 });
  assert.deepEqual(calls, ['a']);
});

test('store: replace заменяет состояние целиком, а не сливает', () => {
  const s = make();
  s.set({ a: 9 }, '@@devtools/jump', { replace: true });
  assert.deepEqual(s.get(), { a: 9 });
  const same = s.get();
  let n = 0;
  s.subscribe(() => n++);
  s.set(same, 'x', { replace: true });
  assert.equal(n, 0, 'та же ссылка — тишина');
});

test('store: select зовёт слушателя только при изменении выбранного по Object.is', () => {
  const s = make();
  const calls = [];
  s.select(
    (st) => st.a,
    (v, prev) => calls.push([v, prev]),
  );
  s.set({ b: { x: 2 } });
  s.set({ a: 1 });
  s.set({ a: 2 });
  s.set({ list: [1], a: 2 });
  s.set({ a: 3 });
  assert.deepEqual(calls, [
    [2, 1],
    [3, 2],
  ]);
});

test('store: select — equals и fireImmediately; отписка снимает слушателя', () => {
  const s = make();
  const calls = [];
  const off = s.select(
    (st) => ({ x: st.b.x }),
    (v, prev) => calls.push([v.x, prev.x]),
    { equals: (p, q) => p.x === q.x, fireImmediately: true },
  );
  s.set({ a: 5 });
  s.set({ b: { x: 1 } });
  s.set({ b: { x: 2 } });
  off();
  s.set({ b: { x: 3 } });
  assert.deepEqual(calls, [
    [1, 1],
    [2, 1],
  ]);
});

test('isSerializable: JSON-значения — да; Set/Map/Date/Error/функции/undefined/NaN/циклы — нет', () => {
  for (const ok of [null, 1, 'a', true, [], {}, { a: [1, { b: null }], c: 'x' }, [[], [{}]]]) {
    assert.equal(isSerializable(ok), true, JSON.stringify(ok));
  }
  const cyclic = {};
  cyclic.self = cyclic;
  for (const bad of [
    undefined,
    () => {},
    new Set([1]),
    new Map(),
    new Date(),
    new Error('x'),
    { a: undefined },
    { f() {} },
    { n: Number.NaN },
    { n: Number.POSITIVE_INFINITY },
    [undefined],
    { s: new Set() },
    cyclic,
    { e: new (class Node {})() },
  ]) {
    assert.equal(isSerializable(bad), false, String(bad));
  }
});

test('store: strict бросает на несериализуемом состоянии (init и set) и не меняет состояние', () => {
  assert.throws(() => createStore({ s: new Set() }, { name: 't', strict: true }), /not serializable/);
  const s = createStore({ a: 1 }, { name: 't', strict: true });
  for (const bad of [{ a: new Date() }, { a: new Map() }, { a: new Error('x') }, { a: () => {} }]) {
    assert.throws(() => s.set(bad), /store t: state is not serializable/);
  }
  assert.deepEqual(s.get(), { a: 1 });
  s.set({ a: [1, 'x', null] });
  assert.deepEqual(s.get().a, [1, 'x', null]);
  const loose = createStore({ a: 1 }, { name: 't' });
  loose.set({ a: new Set() });
  assert.ok(loose.get().a instanceof Set, 'без strict — без проверки');
});

test('store: исключение слушателя не лишает остальных уведомления и уходит в reportError; состояние уже обновлено', () => {
  const s = make();
  const calls = [];
  const boom = new Error('listener boom');
  s.subscribe(() => {
    throw boom;
  });
  s.subscribe((state) => calls.push(state.a));
  s.select(
    (st) => st.a,
    (v) => calls.push(`sel${v}`),
  );
  reported.length = 0;
  s.set({ a: 2 });
  assert.deepEqual(calls, [2, 'sel2']);
  assert.deepEqual(reported, [boom]);
  assert.equal(s.get().a, 2);
});
