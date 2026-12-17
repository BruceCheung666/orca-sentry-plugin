import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fmtPct, tagShares } from '../panel/views/tag-dist.js';

const tag = (key, totalValues, top = [['a', totalValues]]) => ({
  key,
  name: key,
  totalValues,
  top: top.map(([value, count]) => ({ value, count })),
});

test('tagShares: доли от totalValues, остаток вне топа — restPct', () => {
  const s = tagShares(
    tag('env', 200, [
      ['prod', 100],
      ['stage', 50],
    ]),
  );
  assert.deepEqual(
    s.values.map((v) => v.pct),
    [50, 25],
  );
  assert.equal(s.restPct, 25);
});

test('tagShares: totalValues меньше суммы топа или нулевой — доли от суммы, остатка нет', () => {
  assert.equal(
    tagShares(
      tag('x', 0, [
        ['a', 3],
        ['b', 1],
      ]),
    ).values[0].pct,
    75,
  );
  assert.equal(
    tagShares(
      tag('x', 2, [
        ['a', 3],
        ['b', 1],
      ]),
    ).restPct,
    0,
  );
});

test('fmtPct: округление, «<1%» и 100% только для единственного значения', () => {
  assert.equal(fmtPct(42.4), '42%');
  assert.equal(fmtPct(0.3), '<1%');
  assert.equal(fmtPct(99.7), '99%');
  assert.equal(fmtPct(100), '100%');
});
