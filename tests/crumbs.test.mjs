import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crumbParts, parseJsonContainer } from '../panel/core/format.js';

test('parseJsonContainer: объект и массив (с пробелами по краям) разбираются', () => {
  assert.deepEqual(parseJsonContainer('{"code":3621,"a":[1]}'), { code: 3621, a: [1] });
  assert.deepEqual(parseJsonContainer('  [1, 2]\n'), [1, 2]);
  assert.deepEqual(parseJsonContainer('{}'), {});
});

test('parseJsonContainer: не-JSON, скаляры, обрезанный JSON и пустая строка — null', () => {
  for (const s of [
    'plain text',
    '"123"',
    '123',
    'true',
    'null',
    '{"a":1',
    '[1, 2',
    '{broken}',
    '',
    '   ',
    undefined,
    null,
    5,
  ]) {
    assert.equal(parseJsonContainer(s), null, String(s));
  }
});

test('crumbParts: JSON в message — раскрывается, summary остаётся строкой message', () => {
  const p = crumbParts({ message: '{"code":1}' });
  assert.deepEqual(p.messageJson, { code: 1 });
  assert.equal(p.summary, '{"code":1}');
  assert.equal(p.data, null);
  assert.equal(p.dataCut, false);
});

test('crumbParts: console-crumb [object Object] показывает сжатый data.arguments', () => {
  const data = { arguments: [{ a: 1 }], logger: 'console' };
  const p = crumbParts({ message: '[object Object]', data });
  assert.equal(p.summary, '[{"a":1}]');
  assert.deepEqual(p.data, data);
  assert.equal(p.messageJson, null);
});

test('crumbParts: без message summary — сжатый data; без data и JSON строка как есть', () => {
  assert.equal(crumbParts({ data: { k: 'v' } }).summary, '{"k":"v"}');
  const plain = crumbParts({ message: 'hello' });
  assert.deepEqual(plain, { summary: 'hello', messageJson: null, data: null, dataCut: false });
  assert.deepEqual(crumbParts({}), { summary: '', messageJson: null, data: null, dataCut: false });
});

test('crumbParts: data { truncated: true } — подпись об обрезке, не JSON; пустой data игнорируется', () => {
  const cut = crumbParts({ message: 'm', data: { truncated: true } });
  assert.equal(cut.dataCut, true);
  assert.equal(cut.data, null);
  assert.equal(crumbParts({ message: 'm', data: {} }).data, null);
  assert.equal(crumbParts({ message: 'm', data: { truncated: true, x: 1 } }).dataCut, false);
});

test('crumbParts: обрезанный воркером JSON в message — обычный текст', () => {
  const p = crumbParts({ message: '{"a":"xxxxxxxx' });
  assert.equal(p.messageJson, null);
  assert.equal(p.summary, '{"a":"xxxxxxxx');
});

test('crumbParts: `{}` и `[]` в message — не раскрываются', () => {
  assert.equal(crumbParts({ message: '{}' }).messageJson, null);
  assert.equal(crumbParts({ message: ' [] ' }).messageJson, null);
  assert.equal(crumbParts({ message: '{"a":null}' }).messageJson?.a, null);
});
