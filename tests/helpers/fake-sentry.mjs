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
