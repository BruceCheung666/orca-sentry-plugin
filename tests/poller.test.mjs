import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffNew, FORGET_AFTER_MS } from '../worker/poller.mjs';

const items = (...ids) => ids.map((id) => ({ id: String(id), title: `issue ${id}` }));
const T0 = 1_800_000_000_000;

test('diffNew: first cycle (known === null) has no new ones, known is filled', () => {
  const r = diffNew(null, items(1, 2, 3), T0);
  assert.deepEqual(r.fresh, []);
  assert.deepEqual(r.known, { 1: T0, 2: T0, 3: T0 });
});

test('diffNew: a new one appeared and is in fresh, known ones only update the timestamp', () => {
  const r = diffNew({ 1: T0, 2: T0 }, items(3, 2, 1), T0 + 180_000);
  assert.deepEqual(
    r.fresh.map((i) => i.id),
    ['3'],
  );
  assert.deepEqual(r.known, { 1: T0 + 180_000, 2: T0 + 180_000, 3: T0 + 180_000 });
});

test('diffNew: fresh order matches the response (sort=new: newest first)', () => {
  const r = diffNew({ 1: T0 }, items(5, 4, 1, 3), T0 + 1);
  assert.deepEqual(
    r.fresh.map((i) => i.id),
    ['5', '4', '3'],
  );
});

test('diffNew: a temporary empty response loses nothing and resurrects nothing', () => {
  const first = diffNew(null, items(1, 2), T0);
  const empty = diffNew(first.known, [], T0 + 180_000);
  assert.deepEqual(empty.fresh, []);
  assert.deepEqual(empty.known, { 1: T0, 2: T0 });
  const back = diffNew(empty.known, items(1, 2), T0 + 360_000);
  assert.deepEqual(back.fresh, [], 'returned issues are not new');
});

test('diffNew: an invisible entry is forgotten only after 24 h', () => {
  const known = { 1: T0, 2: T0 };
  const before = diffNew(known, items(2), T0 + FORGET_AFTER_MS - 1);
  assert.ok('1' in before.known);
  const after = diffNew(known, items(2), T0 + FORGET_AFTER_MS);
  assert.ok(!('1' in after.known));
  assert.deepEqual(after.known, { 2: T0 + FORGET_AFTER_MS });
  // a forgotten entry becomes "new" again on return
  assert.deepEqual(
    diffNew(after.known, items(1, 2), T0 + FORGET_AFTER_MS + 1).fresh.map((i) => i.id),
    ['1'],
  );
});

test('diffNew: empty known ({}) is not the first cycle: all visible ones are new', () => {
  assert.deepEqual(
    diffNew({}, items(1, 2), T0).fresh.map((i) => i.id),
    ['1', '2'],
  );
});

test('diffNew: junk in items and known does not break the cycle; the input known is not mutated', () => {
  const known = { 1: T0, 2: 'oops' };
  const snapshot = JSON.stringify(known);
  const r = diffNew(known, [null, {}, { id: 3 }, { id: '' }, { id: '4' }, ...items(1)], T0 + 1);
  assert.deepEqual(
    r.fresh.map((i) => i.id),
    ['4'],
  );
  assert.deepEqual(r.known, { 1: T0 + 1, 4: T0 + 1 });
  assert.equal(JSON.stringify(known), snapshot);
  assert.deepEqual(diffNew(null, undefined, T0), { fresh: [], known: {} });
});
