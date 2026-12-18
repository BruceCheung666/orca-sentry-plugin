import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { SentryError } from '../worker/errors.mjs';
import { apiUrl, orgPath, parseLink, request } from '../worker/sentry-api.mjs';
import { startFakeSentry } from './helpers/fake-sentry.mjs';

const TOKEN = 'sntryu_0123456789abcdef0123456789abcdef';
let sentry;
let conn;

before(async () => {
  sentry = await startFakeSentry();
  conn = { url: `${sentry.url}/`, token: TOKEN };
});
after(() => sentry.close());

const rejects = (p, check) =>
  assert.rejects(p, (e) => {
    assert.ok(e instanceof SentryError, 'SentryError');
    assert.equal(e.code, 'action_failed');
    assert.ok(!String(e.message).includes(TOKEN), 'token is not in the error text');
    check(e);
    return true;
  });

test('apiUrl: no double slashes, /api/0/ exactly once, query with repeated parameters', () => {
  assert.equal(apiUrl('https://s.io/', '/organizations/a/'), 'https://s.io/api/0/organizations/a/');
  assert.equal(apiUrl('https://s.io/api/0/', ''), 'https://s.io/api/0/');
  assert.equal(apiUrl(' https://h/sentry// ', 'x/'), 'https://h/sentry/api/0/x/');
  assert.equal(
    apiUrl('https://s.io', 'organizations/a/issues/', { id: ['1', '2'], query: 'is:unresolved', cursor: null }),
    'https://s.io/api/0/organizations/a/issues/?id=1&id=2&query=is%3Aunresolved',
  );
  assert.equal(orgPath('my org', '/issues/'), 'organizations/my%20org/issues/');
});

test('parseLink: next/previous with cursor and results', () => {
  const h =
    '<https://s.io/api/0/x/?cursor=0:0:1>; rel="previous"; results="false"; cursor="0:0:1", ' +
    '<https://s.io/api/0/x/?cursor=0:100:0>; rel="next"; results="true"; cursor="0:100:0"';
  assert.deepEqual(parseLink(h), {
    previous: { cursor: '0:0:1', results: false },
    next: { cursor: '0:100:0', results: true },
  });
  assert.deepEqual(parseLink(null), { next: null, previous: null });
});

test('request: Authorization Bearer, Accept, JSON body, Link pagination', async () => {
  sentry.route('PUT /api/0/organizations/acme/issues/', (r) => ({
    body: { got: JSON.parse(r.body), ids: r.query.getAll('id') },
    headers: {
      Link: '<x>; rel="previous"; results="false"; cursor="1:0:1", <y>; rel="next"; results="true"; cursor="1:100:0"',
    },
  }));
  const res = await request(conn, orgPath('acme', 'issues/'), {
    method: 'PUT',
    query: { id: ['7', '8'] },
    body: { status: 'resolved' },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { got: { status: 'resolved' }, ids: ['7', '8'] });
  assert.deepEqual(res.next, { cursor: '1:100:0', results: true });
  const rec = sentry.requests.at(-1);
  assert.equal(rec.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(rec.headers.accept, 'application/json');
  assert.equal(rec.headers['content-type'], 'application/json');
  assert.equal(rec.path, '/api/0/organizations/acme/issues/');
});

test('request: 401 with a string detail', async () => {
  sentry.route('GET /api/0/', () => ({ status: 401, body: { detail: 'Invalid token' } }));
  await rejects(request(conn, ''), (e) => {
    assert.equal(e.status, 401);
    assert.equal(e.detail, 'Invalid token');
    assert.match(e.message, /401.*Invalid token/);
  });
});

test('request: 401 with an object detail { code, message, extra }', async () => {
  sentry.route('GET /api/0/sso/', () => ({
    status: 401,
    body: { detail: { code: 'sso-required', message: 'Must login via SSO', extra: { loginUrl: 'https://x' } } },
  }));
  await rejects(request(conn, 'sso/'), (e) => {
    assert.equal(e.status, 401);
    assert.deepEqual(e.detail, { code: 'sso-required', message: 'Must login via SSO' });
    assert.match(e.message, /Must login via SSO/);
  });
});

test('request: 403 and 404', async () => {
  sentry.route('GET /api/0/organizations/acme/', () => ({
    status: 403,
    body: { detail: 'You do not have permission to perform this action.' },
  }));
  await rejects(request(conn, orgPath('acme')), (e) => assert.equal(e.status, 403));
  await rejects(request(conn, 'nope/'), (e) => {
    assert.equal(e.status, 404);
    assert.equal(e.detail, 'The requested resource does not exist');
  });
});

test('request: 429 without Retry-After → resetAt from X-Sentry-Rate-Limit-Reset', async () => {
  sentry.route('GET /api/0/busy/', () => ({
    status: 429,
    body: { detail: 'You are attempting to use this endpoint too frequently. Limit is 40 requests in 1 seconds' },
    headers: { 'X-Sentry-Rate-Limit-Reset': '1760000000', 'X-Sentry-Rate-Limit-Remaining': '0' },
  }));
  await rejects(request(conn, 'busy/'), (e) => {
    assert.equal(e.status, 429);
    assert.equal(e.resetAt, 1760000000 * 1000);
  });
});

test('request: a non-JSON response is an error, no HTML in the text', async () => {
  sentry.route('GET /api/0/html/', () => ({ status: 502, raw: '<html>Bad gateway</html>' }));
  await rejects(request(conn, 'html/'), (e) => {
    assert.equal(e.status, 502);
    assert.equal(e.detail, undefined);
    assert.doesNotMatch(e.message, /<html>/);
  });
  sentry.route('GET /api/0/page/', () => ({ status: 200, raw: '<html>login</html>' }));
  await rejects(request(conn, 'page/'), (e) => {
    assert.match(e.message, /does not look like the Sentry API/);
    assert.equal(e.errorCode, 'bad_response');
  });
});

test('request: timeout and unreachable host → status 0 with readable text', async () => {
  sentry.route('GET /api/0/slow/', () => ({ delayMs: 500, body: {} }));
  await rejects(request(conn, 'slow/', { timeoutMs: 50 }), (e) => {
    assert.equal(e.status, 0);
    assert.match(e.message, /did not respond within/);
    assert.equal(e.errorCode, 'timeout');
  });
  await rejects(request({ url: 'http://127.0.0.1:1', token: TOKEN }, ''), (e) => {
    assert.equal(e.status, 0);
    assert.match(e.message, /is unreachable/);
    assert.equal(e.errorCode, 'network_error');
  });
});

test('request: an error echoing the token in detail has the token stripped', async () => {
  sentry.route('GET /api/0/echo/', () => ({ status: 400, body: { detail: `bad header Bearer ${TOKEN}` } }));
  await rejects(request(conn, 'echo/'), (e) => assert.ok(!String(e.detail).includes(TOKEN)));
});

test('request: status → stable errorCode in the message prefix; code stays the host code', async () => {
  const cases = [
    [401, 'sentry_unauthorized'],
    [403, 'sentry_forbidden'],
    [404, 'sentry_not_found'],
    [429, 'sentry_rate_limited'],
    [500, 'sentry_unavailable'],
    [503, 'sentry_unavailable'],
    [400, undefined],
  ];
  for (const [status, errorCode] of cases) {
    sentry.route('GET /api/0/codes/', () => ({ status, body: { detail: 'Why' } }));
    await rejects(request(conn, 'codes/'), (e) => {
      assert.equal(e.errorCode, errorCode, String(status));
      assert.equal(e.message.startsWith('[') ? e.message.slice(1, e.message.indexOf(']')) : undefined, errorCode);
      assert.match(e.message, /\(\d{3}\): Why$/, 'Sentry detail comes after the first ": "');
    });
  }
});
