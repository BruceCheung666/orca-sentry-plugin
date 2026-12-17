import assert from 'node:assert/strict';
import { test } from 'node:test';
import { barsOf, bucketAt, fmtBucket, intervalSeconds, niceMax } from '../panel/views/issue-graph.js';

test('niceMax: верх шкалы — 1/2/5 × 10^n, пустой ряд — 1', () => {
  const cases = [
    [0, 1],
    [1, 1],
    [3, 5],
    [5, 5],
    [6, 10],
    [11, 20],
    [47, 50],
    [101, 200],
    [999, 1000],
    [1234, 2000],
  ];
  for (const [max, top] of cases) {
    assert.equal(niceMax(max), top, String(max));
  }
  assert.equal(niceMax(Number.NaN), 1);
});

test('barsOf: высота пропорциональна верху шкалы, нулевая корзина — без столбика, малая — не меньше минимума', () => {
  const { top, bars } = barsOf([
    [100, 0],
    [200, 50],
    [300, 1],
    [400, 20],
  ]);
  assert.equal(top, 50);
  assert.deepEqual(
    bars.map((b) => b.h),
    [0, 100, 2, 40],
  );
  assert.equal(bars[1].y, 0, 'самый высокий упирается в верх шкалы');
  assert.ok(
    bars.every((b) => b.y + b.h === 100),
    'все столбики стоят на базовой линии',
  );
  assert.deepEqual(
    bars.map((b) => b.ts),
    [100, 200, 300, 400],
  );
  assert.ok(bars[1].x > bars[0].x + bars[0].w - 1e-9, 'столбики не пересекаются');
});

test('barsOf: пустой ряд не падает', () => {
  assert.deepEqual(barsOf([]), { top: 1, bars: [] });
});

test('bucketAt: корзина под курсором; края и вне графика', () => {
  assert.equal(bucketAt(0, 100, 4), 0);
  assert.equal(bucketAt(24.9, 100, 4), 0);
  assert.equal(bucketAt(25, 100, 4), 1);
  assert.equal(bucketAt(100, 100, 4), 3, 'правый край — последняя корзина');
  assert.equal(bucketAt(-1, 100, 4), -1);
  assert.equal(bucketAt(101, 100, 4), -1);
  assert.equal(bucketAt(5, 0, 4), -1);
  assert.equal(bucketAt(5, 100, 0), -1);
});

test('intervalSeconds: интервалы воркера', () => {
  assert.deepEqual(['5m', '1h', '6h', '12h', '1d'].map(intervalSeconds), [300, 3600, 21600, 43200, 86400]);
  assert.equal(intervalSeconds('x'), 0);
  assert.equal(intervalSeconds(undefined), 0);
});

test('fmtBucket: суточная корзина — без времени, часовая — со временем', () => {
  const ts = Date.UTC(2026, 11, 17, 10, 30) / 1000;
  assert.match(fmtBucket(ts, '1h'), /\d:\d\d/);
  assert.doesNotMatch(fmtBucket(ts, '1d'), /\d:\d\d/);
});
