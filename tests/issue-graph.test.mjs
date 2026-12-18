import assert from 'node:assert/strict';
import { test } from 'node:test';
import { barsOf, bucketAt, fmtBucket, intervalSeconds, niceMax } from '../panel/views/issue-graph.js';

test('niceMax: the scale top is 1/2/5 × 10^n, an empty series — 1', () => {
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

test('barsOf: height is proportional to the scale top, a zero bucket has no bar, a small one is no less than the minimum', () => {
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
  assert.equal(bars[1].y, 0, 'the tallest reaches the scale top');
  assert.ok(
    bars.every((b) => b.y + b.h === 100),
    'all bars stand on the baseline',
  );
  assert.deepEqual(
    bars.map((b) => b.ts),
    [100, 200, 300, 400],
  );
  assert.ok(bars[1].x > bars[0].x + bars[0].w - 1e-9, 'bars do not overlap');
});

test('barsOf: an empty series does not crash', () => {
  assert.deepEqual(barsOf([]), { top: 1, bars: [] });
});

test('bucketAt: the bucket under the cursor; edges and outside the graph', () => {
  assert.equal(bucketAt(0, 100, 4), 0);
  assert.equal(bucketAt(24.9, 100, 4), 0);
  assert.equal(bucketAt(25, 100, 4), 1);
  assert.equal(bucketAt(100, 100, 4), 3, 'the right edge is the last bucket');
  assert.equal(bucketAt(-1, 100, 4), -1);
  assert.equal(bucketAt(101, 100, 4), -1);
  assert.equal(bucketAt(5, 0, 4), -1);
  assert.equal(bucketAt(5, 100, 0), -1);
});

test('intervalSeconds: worker intervals', () => {
  assert.deepEqual(['5m', '1h', '6h', '12h', '1d'].map(intervalSeconds), [300, 3600, 21600, 43200, 86400]);
  assert.equal(intervalSeconds('x'), 0);
  assert.equal(intervalSeconds(undefined), 0);
});

test('fmtBucket: a daily bucket has no time, an hourly one has a time', () => {
  const ts = Date.UTC(2026, 11, 17, 10, 30) / 1000;
  assert.match(fmtBucket(ts, '1h'), /\d:\d\d/);
  assert.doesNotMatch(fmtBucket(ts, '1d'), /\d:\d\d/);
});
