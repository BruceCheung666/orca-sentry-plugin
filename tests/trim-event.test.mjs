import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_BREADCRUMBS,
  MAX_CRUMB_DATA,
  MAX_EVENT_BYTES,
  MAX_REQUEST_DATA,
  toRelease,
  trimEvent,
} from '../worker/trim-event.mjs';
import { eventFixture } from './helpers/fake-sentry.mjs';

const size = (v) => Buffer.byteLength(JSON.stringify(v));
// Worker response invariants (pitfalls): plain JSON and a 900 KiB budget.
function check(out) {
  const text = JSON.stringify(out);
  assert.deepEqual(JSON.parse(text), out, 'plain JSON');
  assert.ok(Buffer.byteLength(text) <= MAX_EVENT_BYTES, `≤ 900 KiB, got ${Buffer.byteLength(text)}`);
  // Keys in `truncated` name what was trimmed, so we look for junk in the rest of the response.
  const body = JSON.stringify({ ...out, truncated: null });
  for (const junk of ['"vars"', '"registers"', '"debugmeta"', '"_meta"', '"packages"', '"sdkUpdates"', '"cookies"']) {
    assert.ok(!body.includes(junk), `no ${junk}`);
  }
  return out;
}
const KEYS = ['filename', 'function', 'lineNo', 'colNo', 'inApp', 'context', 'module', 'absPath'];

test('trimEvent: a small event keeps contract fields without loss', () => {
  const raw = eventFixture();
  const out = check(trimEvent(raw));
  assert.deepEqual(Object.keys(out).sort(), [
    'breadcrumbs',
    'contexts',
    'dateCreated',
    'eventID',
    'exception',
    'message',
    'nextEventID',
    'platform',
    'previousEventID',
    'release',
    'request',
    'tags',
    'title',
    'truncated',
    'user',
  ]);
  assert.equal(out.eventID, raw.eventID);
  assert.equal(out.title, 'TypeError: boom');
  assert.equal(out.platform, 'javascript');
  assert.equal(out.dateCreated, raw.dateCreated);
  assert.equal(out.previousEventID, 'b'.repeat(32));
  assert.equal(out.nextEventID, null);
  assert.deepEqual(out.tags, raw.tags);
  assert.deepEqual(out.user, {
    id: 'u1',
    email: 'jane@example.com',
    username: 'jane',
    ipAddress: '10.0.0.1',
    name: 'Jane',
  });
  assert.deepEqual(out.contexts, {
    os: { name: 'macOS', version: '15.1' },
    browser: { name: 'Chrome', version: '120' },
    runtime: { name: 'node', version: '24.1.0' },
    device: { name: 'MacBookPro18,1', version: 'arm64' },
  });
  assert.deepEqual(out.release, { version: 'web@1.2.3+abcdef', shortVersion: '1.2.3' });
  assert.deepEqual(out.request, {
    method: 'POST',
    url: 'https://app.example/api/x',
    query: [['q', '1']],
    fragment: '',
    data: 'a=1',
    headers: [
      ['Content-Type', 'application/json'],
      ['User-Agent', 'test'],
    ],
    inferredContentType: 'application/json',
  });
  assert.equal(out.breadcrumbs.length, 5);
  assert.deepEqual(out.breadcrumbs[0], {
    type: 'default',
    category: 'http',
    level: 'info',
    message: 'crumb 0',
    timestamp: '2026-12-17T09:00:00.000Z',
    data: { i: 0 },
  });
  assert.equal(out.exception.values.length, 2);
  const main = out.exception.values[0];
  assert.deepEqual(
    { type: main.type, value: main.value, mechanism: main.mechanism },
    { type: 'TypeError', value: 'boom', mechanism: { type: 'onerror', handled: false } },
  );
  assert.equal(main.frames.length, 6);
  assert.deepEqual(Object.keys(main.frames[0]), KEYS);
  assert.equal(out.threads, undefined, 'threads only if present in the event');
  // Only what the ticket says to always remove is trimmed.
  assert.deepEqual(Object.keys(out.truncated).sort(), ['context', 'registers', 'removed']);
  assert.deepEqual(out.truncated.removed, ['debugmeta', '_meta', 'packages', 'sdkUpdates']);
});

test('trimEvent: frames newest-first (python as is), context ≤ 5 lines around lineNo', () => {
  const raw = eventFixture({ frames: 4 });
  const src = raw.entries[0].data.values[1].stacktrace.frames;
  const js = trimEvent(raw).exception.values;
  assert.equal(js[0].type, 'TypeError', 'exception values are newest-first together with the frames');
  assert.deepEqual(
    js[0].frames.map((f) => f.function),
    src.map((f) => f.function).reverse(),
  );
  const py = trimEvent(eventFixture({ frames: 4, platform: 'python' })).exception.values;
  assert.equal(py[1].type, 'TypeError');
  assert.deepEqual(
    py[1].frames.map((f) => f.function),
    src.map((f) => f.function),
  );

  const f = js[0].frames.at(-1);
  assert.deepEqual(
    f.context.map(([n]) => n),
    [18, 19, 20, 21, 22],
  );
  assert.equal(f.lineNo, 20);
  assert.equal(f.inApp, true);
  assert.equal(js[0].frames.at(-2).inApp, false);
  // A long line (minified JS) is cut; a frame without lineNo loses its context.
  const long = trimEvent(eventFixture({ frames: 1, line: 5000 }));
  assert.ok(long.exception.values[0].frames[0].context.every(([, s]) => s.length <= 301));
  assert.ok(long.truncated.lines > 0);
  const noLine = eventFixture({ frames: 1 });
  delete noLine.entries[0].data.values[1].stacktrace.frames[0].lineNo;
  assert.deepEqual(trimEvent(noLine).exception.values[0].frames[0].context, []);
});

test('trimEvent: 300 frames with vars, vars removed, all frames in place', () => {
  const raw = eventFixture({ frames: 300, vars: 4096 });
  assert.ok(size(raw) > 2 * 1024 * 1024, 'the fixture is heavy');
  const out = check(trimEvent(raw));
  assert.equal(out.exception.values[0].frames.length, 300);
  for (const fr of out.exception.values[0].frames) {
    assert.deepEqual(Object.keys(fr), KEYS);
    assert.ok(fr.context.length <= 5);
  }
  assert.equal(out.truncated.vars, 302);
  assert.equal(out.truncated.size, undefined, 'the budget was not needed');
});

test('trimEvent: 1000 breadcrumbs, the last 100, data ≤ 1 KiB; request.data ≤ 4 KiB', () => {
  const raw = eventFixture({ crumbs: 1000, crumbData: 2000, requestData: { body: 'r'.repeat(10_000) } });
  const out = check(trimEvent(raw));
  assert.equal(out.breadcrumbs.length, MAX_BREADCRUMBS);
  assert.equal(out.breadcrumbs.at(-1).message, 'crumb 999', 'the last ones, in the original order');
  assert.equal(out.breadcrumbs[0].message, 'crumb 900');
  assert.deepEqual(out.truncated.breadcrumbs, { total: 1000, kept: 100 });
  for (const b of out.breadcrumbs) {
    assert.ok(size(b.data) <= MAX_CRUMB_DATA);
    assert.deepEqual(b.data, { truncated: true });
  }
  assert.equal(out.truncated.breadcrumbData, 100);
  assert.equal(typeof out.request.data, 'string');
  assert.ok(Buffer.byteLength(out.request.data) <= MAX_REQUEST_DATA);
  assert.equal(out.truncated.requestData, 1);

  const small = trimEvent(eventFixture({ crumbs: 3, crumbData: 500, requestData: { a: 1 } }));
  assert.equal(small.breadcrumbs[0].data.blob.length, 500, 'data ≤ 1 KiB stays as is');
  assert.deepEqual(small.request.data, { a: 1 });
});

test('trimEvent: a 3 MiB fixture fits into 900 KiB', () => {
  const raw = eventFixture({ frames: 300, vars: 4096, crumbs: 1000, crumbData: 1200, line: 200 });
  assert.ok(size(raw) >= 3 * 1024 * 1024, `fixture ≥ 3 MiB, got ${size(raw)}`);
  const out = check(trimEvent(raw));
  assert.equal(out.exception.values[0].frames.length, 300);
  assert.equal(out.breadcrumbs.length, MAX_BREADCRUMBS);
});

test('trimEvent: budget: a pathological event is shrunk step by step, the response ≤ the limit', () => {
  // 40 threads × 300 frames with long context, many times over the budget.
  const raw = eventFixture({ frames: 300, threads: 40, line: 290, crumbs: 200, crumbData: 900 });
  const out = check(trimEvent(raw));
  assert.equal(out.truncated.size, true);
  assert.ok(out.exception.values[0].frames.length > 0, 'the main exception stack is preserved');
  assert.ok(!out.threads || out.threads.values.every((th) => th.crashed || th.current || th.frames.length === 0));

  const tiny = check(trimEvent(eventFixture({ frames: 300 }), { maxBytes: 20 * 1024 }));
  assert.ok(size(tiny) <= 20 * 1024);
  assert.equal(tiny.truncated.size, true);
  assert.equal(tiny.title, 'TypeError: boom', 'the title always stays');
});

test('trimEvent: junk input does not crash and yields no undefined/NaN', () => {
  for (const raw of [null, undefined, 'x', {}, { entries: 'x', tags: 'y', contexts: 5 }]) {
    const out = check(trimEvent(raw));
    assert.deepEqual(out.exception, { values: [] });
    assert.deepEqual(out.breadcrumbs, []);
    assert.equal(out.request, null);
  }
  const weird = eventFixture({ frames: 1 });
  weird.entries[0].data.values[1].stacktrace.frames[0].lineNo = 'NaN';
  weird.entries[0].data.values[1].stacktrace.frames[0].context = [[1, null], ['x', 'y'], 'z'];
  check(trimEvent(weird));
  // A message without an exception: stacktrace entry → a value without a type, message from the entry.
  const msg = check(
    trimEvent({
      eventID: 'e1',
      entries: [
        { type: 'message', data: { formatted: 'hello' } },
        { type: 'stacktrace', data: { frames: [{ filename: 'a.js', lineNo: 1 }] } },
      ],
    }),
  );
  assert.equal(msg.message, 'hello');
  assert.deepEqual(msg.exception.values[0].type, null);
  assert.equal(msg.exception.values[0].frames[0].filename, 'a.js');
});

test('toRelease: object, string, empty', () => {
  assert.deepEqual(toRelease({ version: 'a@1', shortVersion: '1' }), { version: 'a@1', shortVersion: '1' });
  assert.deepEqual(toRelease({ version: 'a@1' }), { version: 'a@1', shortVersion: 'a@1' });
  assert.deepEqual(toRelease('v2'), { version: 'v2', shortVersion: 'v2' });
  assert.equal(toRelease(null), null);
  assert.equal(toRelease({}), null);
});
