import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRouter, parseRoute, route, routeToString } from '../panel/core/router.js';

test('routeToString: issues, connections, issue/<id>?event=<eid>', () => {
  assert.equal(routeToString(route('issues')), 'issues');
  assert.equal(routeToString(route('connections')), 'connections');
  assert.equal(routeToString(route('issue', { id: '42', event: 'latest' })), 'issue/42?event=latest');
  assert.equal(routeToString(route('issue', { id: '42' })), 'issue/42');
  assert.equal(routeToString(route('issue', { id: 'a/b c', event: 'x&y' })), 'issue/a%2Fb%20c?event=x%26y');
});

test('parseRoute: inverse of routeToString', () => {
  assert.deepEqual(parseRoute('issues'), { name: 'issues', params: {} });
  assert.deepEqual(parseRoute('connections'), { name: 'connections', params: {} });
  assert.deepEqual(parseRoute('issue/42?event=latest'), { name: 'issue', params: { id: '42', event: 'latest' } });
  assert.deepEqual(parseRoute('issue/42'), { name: 'issue', params: { id: '42' } });
  for (const r of [
    route('issues'),
    route('connections'),
    route('issue', { id: '7' }),
    route('issue', { id: 'a/b c', event: 'x&y=z' }),
  ]) {
    assert.deepEqual(parseRoute(routeToString(r)), r, routeToString(r));
  }
  assert.deepEqual(parseRoute('/issue/42?event=e1'), { name: 'issue', params: { id: '42', event: 'e1' } }, 'leading /');
});

test('parseRoute: an unknown or broken route -> issues', () => {
  const home = { name: 'issues', params: {} };
  for (const bad of ['', 'nope', 'issue', 'issue/', 'issue/1/2', 'issues/1', 'issue/%E0%A4%A', undefined, null, 42]) {
    assert.deepEqual(parseRoute(bad), home, String(bad));
  }
  assert.deepEqual(route('nope', { id: '1' }), home);
});

test('route: params are normalized: only the known screen keys, all as strings, empty ones dropped', () => {
  assert.deepEqual(route('issue', { id: 5, event: '', foo: 'x' }), { name: 'issue', params: { id: '5' } });
  assert.deepEqual(route('issues', { id: '1' }), { name: 'issues', params: {} });
  assert.deepEqual(parseRoute('issue/1?foo=bar&event=e'), { name: 'issue', params: { id: '1', event: 'e' } });
});

test('router.go: the current route goes to the stack, the registered function renders', () => {
  const router = createRouter();
  const drawn = [];
  router.mount(() => drawn.push(routeToString(router.current)));
  assert.equal(routeToString(router.current), 'issues');
  router.go(route('issue', { id: '1', event: 'latest' }));
  router.go('connections');
  assert.deepEqual(drawn, ['issue/1?event=latest', 'connections']);
  assert.deepEqual(router.stack.map(routeToString), ['issues', 'issue/1?event=latest']);
});

test('router.back: through the stack; empty stack -> fallback (issues by default)', () => {
  const router = createRouter();
  router.go(route('issue', { id: '1' }));
  router.go('connections');
  router.back();
  assert.equal(routeToString(router.current), 'issue/1');
  router.back();
  assert.equal(routeToString(router.current), 'issues');
  router.back();
  assert.equal(routeToString(router.current), 'issues', 'stack empty: issues');
  router.back('connections');
  assert.equal(routeToString(router.current), 'connections', 'stack empty: own fallback');
});

test('router.go: the same route is not duplicated in the stack but is redrawn', () => {
  const router = createRouter();
  let draws = 0;
  router.mount(() => draws++);
  router.go('issues');
  router.go('issues');
  assert.equal(draws, 2);
  assert.deepEqual(router.stack, []);
});

test('router.go also accepts a route string; unknown -> issues', () => {
  const router = createRouter('connections');
  router.go('issue/9?event=e1');
  assert.deepEqual(router.current, { name: 'issue', params: { id: '9', event: 'e1' } });
  router.go('мусор');
  assert.deepEqual(router.current, { name: 'issues', params: {} });
});

test('router.replace is a redirect without stack and rendering; update edits the current route params silently', () => {
  const router = createRouter();
  let draws = 0;
  router.mount(() => draws++);
  router.go(route('issue', { id: '1', event: 'latest' }));
  router.update({ event: 'e2' });
  assert.deepEqual(router.current, { name: 'issue', params: { id: '1', event: 'e2' } });
  router.update({ foo: 'x' });
  assert.deepEqual(router.current.params, { id: '1', event: 'e2' }, 'foreign keys dropped');
  router.replace('connections');
  assert.equal(routeToString(router.current), 'connections');
  assert.equal(draws, 1, 'only go renders');
  assert.deepEqual(router.stack.map(routeToString), ['issues'], 'replace leaves the stack alone');
});

test('router: the stack is capped, render without mount is safe', () => {
  const router = createRouter();
  assert.equal(router.render(), undefined);
  for (let i = 0; i < 120; i++) {
    router.go(route('issue', { id: String(i) }));
  }
  assert.equal(router.stack.length, 50);
  assert.equal(routeToString(router.stack.at(-1)), 'issue/118');
});
