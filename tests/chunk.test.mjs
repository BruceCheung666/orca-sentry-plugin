import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_ANSWER, PART_TTL_MS, createAnswers, wrapHandle } from '../worker/chunk.mjs';

const big = (bytes) => ({
  items: Array.from({ length: Math.ceil(bytes / 100) }, (_, i) => ({ i, s: `${'ж"\\x'.repeat(20)}😀` })),
});

test('chunk: small response is plain JSON, undefined → null, no __parts', () => {
  const a = createAnswers();
  assert.equal(a.pack(undefined), null);
  assert.deepEqual(a.pack({ ok: true, skip: undefined, n: NaN }), { ok: true, n: null });
  assert.equal(a.pending, 0);
});

test('chunk: a ~2 MiB response is split into parts ≤ MAX_ANSWER, reassembles, parts are deleted after reading', () => {
  const a = createAnswers();
  const value = big(2 * 1024 * 1024);
  const first = a.pack(value);
  assert.ok(first.__parts.count > 1);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= MAX_ANSWER);
  assert.equal(a.pending, 1);

  let text = first.part;
  for (let index = 1; index < first.__parts.count; index++) {
    const r = a.part({ id: first.__parts.id, index });
    assert.ok(Buffer.byteLength(JSON.stringify(r)) <= MAX_ANSWER);
    text += r.part;
  }
  assert.deepEqual(JSON.parse(text), value);
  assert.equal(a.pending, 0, 'the answer is deleted after the last part');
  assert.throws(() => a.part({ id: first.__parts.id, index: 1 }), { code: 'action_failed' });
});

test('chunk: unread parts expire after PART_TTL_MS', () => {
  let t = 1_000_000;
  const a = createAnswers({ now: () => t });
  const first = a.pack(big(1.5 * 1024 * 1024));
  t += PART_TTL_MS + 1;
  assert.throws(() => a.part({ id: first.__parts.id, index: 1 }), { errorCode: 'answer_expired' });
  assert.equal(a.pending, 0);
});

test('chunk: a response over MAX_TOTAL is an error, not parts', () => {
  const a = createAnswers({ maxTotal: 2 * 1024 * 1024 });
  assert.throws(() => a.pack(big(3 * 1024 * 1024)), { code: 'action_failed', errorCode: 'answer_too_large' });
});

test('chunk: wrapHandle runs the response through pack and passes input/context', async () => {
  const registered = {};
  const handle = wrapHandle({ handle: (name, fn) => (registered[name] = fn) }, createAnswers());
  handle('echo', (input, ctx) => ({ input, panel: ctx.panel.id, gone: undefined }));
  assert.deepEqual(await registered.echo({ q: 1 }, { panel: { id: 'p1' } }), { input: { q: 1 }, panel: 'p1' });
});
