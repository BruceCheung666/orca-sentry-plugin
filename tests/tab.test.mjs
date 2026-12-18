import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMarker, tabShowTarget } from '../panel/layouts/tab.js';
import { markerContent } from '../worker/workspace.mjs';

test('tab: the worker marker is read by the panel as is', () => {
  assert.deepEqual(parseMarker(markerContent({ connectionId: 'c1', issueId: '42' })), {
    connectionId: 'c1',
    issueId: '42',
  });
  assert.deepEqual(parseMarker(markerContent()), { connectionId: null, issueId: null });
});

test('tab: a broken or foreign marker selects nothing, no exception', () => {
  for (const text of ['', 'not json', 'null', '[]', '{"connectionId":5,"issueId":{}}', '{"issueId":""}']) {
    assert.deepEqual(parseMarker(text), { connectionId: null, issueId: null }, text);
  }
});

test('tab: tab.show from another workspace is ignored; own id unknown: accepted', () => {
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
