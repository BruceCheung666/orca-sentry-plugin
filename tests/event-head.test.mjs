import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventLinks, revealEventId } from '../panel/views/event-head.js';

const EVENT = { issueId: '1001', projectSlug: 'web', eventId: 'a'.repeat(32) };

test('eventLinks: sentry.io — JSON and the event page', () => {
  const links = eventLinks({ url: 'https://sentry.io', org: 'acme' }, EVENT);
  assert.equal(links.json, `https://sentry.io/api/0/projects/acme/web/events/${'a'.repeat(32)}/json/`);
  assert.equal(links.web, `https://sentry.io/organizations/acme/issues/1001/events/${'a'.repeat(32)}/`);
});

test('eventLinks: self-hosted with a path and a port, a trailing `/` on the url is not doubled', () => {
  const links = eventLinks({ url: 'http://sentry.local:9000/sub/', org: 'acme' }, EVENT);
  assert.ok(links.json.startsWith('http://sentry.local:9000/sub/api/0/projects/acme/web/events/'));
  assert.ok(links.web.startsWith('http://sentry.local:9000/sub/organizations/acme/issues/1001/events/'));
});

test('eventLinks: segments are encoded, `/`, `?` and `#` do not leave their segment', () => {
  const links = eventLinks(
    { url: 'https://sentry.io', org: 'a/b?c' },
    { issueId: '1#2', projectSlug: '../x y', eventId: 'e/1?q=1' },
  );
  assert.equal(links.json, 'https://sentry.io/api/0/projects/a%2Fb%3Fc/..%2Fx%20y/events/e%2F1%3Fq%3D1/json/');
  assert.equal(links.web, 'https://sentry.io/organizations/a%2Fb%3Fc/issues/1%232/events/e%2F1%3Fq%3D1/');
});

test('eventLinks: no project slug — web only, no issue — json only, no connection/ID — nothing', () => {
  const conn = { url: 'https://sentry.io', org: 'acme' };
  assert.equal(eventLinks(conn, { ...EVENT, projectSlug: undefined }).json, null);
  assert.ok(eventLinks(conn, { ...EVENT, projectSlug: undefined }).web);
  assert.equal(eventLinks(conn, { ...EVENT, issueId: null }).web, null);
  assert.ok(eventLinks(conn, { ...EVENT, issueId: null }).json);
  assert.deepEqual(eventLinks(null, EVENT), { json: null, web: null });
  assert.deepEqual(eventLinks(conn, { ...EVENT, eventId: '' }), { json: null, web: null });
});

test('eventLinks: "." and ".." in segments are dot-segments, the link is null', () => {
  const conn = { url: 'https://sentry.io', org: 'acme' };
  assert.equal(eventLinks(conn, { ...EVENT, projectSlug: '..' }).json, null);
  assert.ok(eventLinks(conn, { ...EVENT, projectSlug: '..' }).web);
  assert.equal(eventLinks(conn, { ...EVENT, issueId: '.' }).web, null);
  assert.ok(eventLinks(conn, { ...EVENT, issueId: '.' }).json);
  assert.deepEqual(eventLinks(conn, { ...EVENT, eventId: '..' }), { json: null, web: null });
  assert.deepEqual(eventLinks({ ...conn, org: '.' }, EVENT), { json: null, web: null });
});

test('revealEventId: the full ID is in a separate header element (not in the button), and that is what gets selected; a repeat does not duplicate', () => {
  const head = {
    el: null,
    querySelector: () => head.el,
    append: (el) => {
      head.el = el;
    },
  };
  const selected = [];
  const select = (el) => selected.push(el);
  const id = 'a'.repeat(32);
  const create = (tag, props, text) => ({ tag, className: props.class, textContent: text });
  revealEventId(head, id, { select, create });
  assert.equal(head.el.className, 'event-head-full mono');
  assert.equal(head.el.textContent, id);
  assert.deepEqual(selected, [head.el]);
  const first = head.el;
  revealEventId(head, id, { select, create });
  assert.equal(head.el, first);
  assert.deepEqual(selected, [first, first]);
});
