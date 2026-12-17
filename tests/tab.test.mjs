import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMarker, tabShowTarget } from '../panel/layouts/tab.js';
import { markerContent } from '../worker/workspace.mjs';

test('таб: маркер воркера читается панелью как есть', () => {
  assert.deepEqual(parseMarker(markerContent({ connectionId: 'c1', issueId: '42' })), {
    connectionId: 'c1',
    issueId: '42',
  });
  assert.deepEqual(parseMarker(markerContent()), { connectionId: null, issueId: null });
});

test('таб: битый или чужой маркер — ничего не выбрано, без исключения', () => {
  for (const text of ['', 'not json', 'null', '[]', '{"connectionId":5,"issueId":{}}', '{"issueId":""}']) {
    assert.deepEqual(parseMarker(text), { connectionId: null, issueId: null }, text);
  }
});

test('таб: tab.show другого workspace игнорируется; свой id неизвестен — принимается', () => {
  const own = 'identity:wt2:local:aaa';
  const p = (workspaceId) => ({ workspaceId, connectionId: 'c1', issueId: '7' });
  assert.deepEqual(tabShowTarget(p(own), own), { connectionId: 'c1', issueId: '7' });
  assert.equal(tabShowTarget(p('identity:wt2:local:bbb'), own), null);
  assert.deepEqual(tabShowTarget(p('identity:wt2:local:bbb'), null), { connectionId: 'c1', issueId: '7' });
  assert.deepEqual(tabShowTarget(p(null), own), { connectionId: 'c1', issueId: '7' });
  assert.deepEqual(tabShowTarget({ workspaceId: own, connectionId: '', issueId: 5 }, own), {
    connectionId: null,
    issueId: null,
  });
});
