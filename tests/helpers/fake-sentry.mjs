// Фейковый Sentry на node:http (research/orca-plugin-testing §6 п.3): маршруты 'METHOD /path', лог запросов.
import { createServer } from 'node:http';

/**
 * routes: { 'GET /api/0/': (req) => ({ status?, body?, raw?, headers?, delayMs? }) }.
 * → { url, requests: [{ method, path, query, headers, body }], route(key, fn), close() }.
 */
export async function startFakeSentry(routes = {}) {
  const table = { ...routes };
  const requests = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
    });
    req.on('end', async () => {
      const u = new URL(req.url, 'http://x');
      const rec = { method: req.method, path: u.pathname, query: u.searchParams, headers: req.headers, body: data };
      requests.push(rec);
      const fn = table[`${req.method} ${u.pathname}`];
      const out = fn ? await fn(rec) : { status: 404, body: { detail: 'The requested resource does not exist' } };
      if (out.delayMs) {
        await new Promise((r) => setTimeout(r, out.delayMs));
      }
      if (res.destroyed) {
        return;
      }
      const raw = out.raw ?? (out.body === undefined ? '' : JSON.stringify(out.body));
      res.writeHead(out.status ?? 200, { 'Content-Type': 'application/json', ...out.headers });
      res.end(raw);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    route(key, fn) {
      table[key] = fn;
    },
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(r);
      }),
  };
}

/** Элемент списка issues как его отдаёт Sentry (research/sentry-api-mvp §2): `count` строкой, лишние поля. */
export function issueFixture(n, overrides = {}) {
  const id = String(1000 + n);
  return {
    id,
    shareId: null,
    shortId: `ACME-${n}`,
    title: `TypeError: boom ${n}`,
    culprit: `app/module${n}.js in handler`,
    permalink: `https://sentry.example/organizations/acme/issues/${id}/`,
    logger: null,
    level: 'error',
    status: 'unresolved',
    statusDetails: {},
    substatus: 'ongoing',
    isPublic: false,
    platform: 'javascript',
    priority: 'high',
    project: { id: '7', name: 'Web', slug: 'web', platform: 'javascript' },
    type: 'error',
    metadata: { type: 'TypeError', value: `boom ${n}`, filename: 'app.js' },
    numComments: 0,
    assignedTo: { type: 'user', id: '42', name: 'Jane', email: 'jane@example.com' },
    isBookmarked: false,
    isSubscribed: true,
    subscriptionDetails: null,
    hasSeen: true,
    annotations: [],
    isUnhandled: true,
    count: String(10 * n + 5),
    userCount: n,
    firstSeen: '2026-12-01T10:00:00Z',
    lastSeen: '2026-12-17T09:00:00Z',
    stats: { '24h': Array.from({ length: 24 }, (_, i) => [1_765_900_000 + i * 3600, i % 3]) },
    ...overrides,
  };
}
