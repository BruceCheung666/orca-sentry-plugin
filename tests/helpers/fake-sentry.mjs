// Fake Sentry on node:http (research/orca-plugin-testing §6 item 3): 'METHOD /path' routes, a request log.
import { createServer } from 'node:http';

/**
 * routes: { 'GET /api/0/': (req) => ({ status?, body?, raw?, headers?, delayMs? }) }.
 * options.port: the 127.0.0.1 port to listen on (0 = any free one).
 * → { url, requests: [{ method, path, query, headers, body }], route(key, fn), close() }.
 */
export async function startFakeSentry(routes = {}, { port = 0 } = {}) {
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
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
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

/** An issues list item as Sentry returns it (research/sentry-api-mvp §2): `count` as a string, extra fields. */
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
    issueCategory: 'error',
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

/**
 * An issue event as Sentry returns it (research/sentry-api-mvp §4): entries, frames oldest-first, fields that are junk for
 * the panel (_meta, packages, sdkUpdates, debugmeta, registers). Weight via options: vars (bytes per frame),
 * crumbData (data bytes per breadcrumb), richCrumbs (appended: a crumb with JSON in message and a console crumb
 * `[object Object]` + data.arguments), line (context line length).
 */
export function eventFixture({
  id = 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  platform = 'javascript',
  frames = 6,
  vars = 0,
  crumbs = 5,
  crumbData = 0,
  richCrumbs = false,
  line = 40,
  threads = 0,
  requestData = 'a=1',
  ...overrides
} = {}) {
  const pad = (n, ch = 'x') => ch.repeat(Math.max(0, n));
  const frame = (i) => {
    const lineNo = 20 + i;
    return {
      filename: `app/module${i}.js`,
      absPath: `/srv/app/module${i}.js`,
      module: `app.module${i}`,
      function: `handler${i}`,
      lineNo,
      colNo: 7,
      inApp: i % 3 !== 1,
      context: Array.from({ length: 11 }, (_, k) => [lineNo - 5 + k, `line ${lineNo - 5 + k} ${pad(line)}`]),
      ...(vars ? { vars: { payload: pad(vars, 'v'), n: i } } : {}),
      platform: null,
      trust: null,
      errors: null,
    };
  };
  const stack = (n) => ({ frames: Array.from({ length: n }, (_, i) => frame(i)), registers: { rip: '0x1' } });
  const entries = [
    {
      type: 'exception',
      data: {
        values: [
          { type: 'ValueError', value: 'cause', mechanism: { type: 'generic', handled: true }, stacktrace: stack(2) },
          {
            type: 'TypeError',
            value: 'boom',
            mechanism: { type: 'onerror', handled: false, data: { x: 1 } },
            stacktrace: stack(frames),
            rawStacktrace: stack(frames),
          },
        ],
        hasSystemFrames: true,
      },
    },
    {
      type: 'breadcrumbs',
      data: {
        values: Array.from({ length: crumbs }, (_, i) => ({
          type: 'default',
          category: i % 2 ? 'console' : 'http',
          level: 'info',
          message: `crumb ${i}`,
          timestamp: new Date(Date.UTC(2026, 11, 17, 9, 0, i)).toISOString(),
          data: crumbData ? { blob: pad(crumbData, 'd') } : { i },
          event_id: null,
        })).concat(
          richCrumbs
            ? [
                {
                  type: 'default',
                  category: 'API ERROR',
                  level: 'error',
                  message: JSON.stringify({ code: 3621, detail: 'quota exceeded', retry: [1, 2, 3] }),
                  timestamp: new Date(Date.UTC(2026, 11, 17, 9, 1, 0)).toISOString(),
                  data: { url: '/api/x', status: 429 },
                },
                {
                  type: 'default',
                  category: 'console',
                  level: 'log',
                  message: '[object Object]',
                  timestamp: new Date(Date.UTC(2026, 11, 17, 9, 1, 1)).toISOString(),
                  data: { arguments: [{ user: 7, ok: true }], logger: 'console' },
                },
              ]
            : [],
        ),
      },
    },
    {
      type: 'request',
      data: {
        method: 'POST',
        url: 'https://app.example/api/x',
        query: [['q', '1']],
        fragment: '',
        data: requestData,
        headers: [
          ['Content-Type', 'application/json'],
          ['User-Agent', 'test'],
        ],
        cookies: [['session', 'secret']],
        env: { REMOTE_ADDR: '1.2.3.4' },
        inferredContentType: 'application/json',
      },
    },
    { type: 'debugmeta', data: { images: [{ code_file: pad(64) }] } },
  ];
  if (threads) {
    entries.push({
      type: 'threads',
      data: {
        values: Array.from({ length: threads }, (_, i) => ({
          id: i,
          name: `thread-${i}`,
          current: i === 0,
          crashed: i === 0,
          state: 'RUNNABLE',
          stacktrace: stack(frames),
        })),
      },
    });
  }
  return {
    id,
    eventID: id,
    groupID: '1001',
    projectID: '7',
    size: 1234,
    title: 'TypeError: boom',
    message: '',
    platform,
    dateCreated: '2026-12-17T09:00:00Z',
    dateReceived: '2026-12-17T09:00:01Z',
    culprit: 'app/module1.js in handler1',
    tags: [
      { key: 'environment', value: 'production' },
      { key: 'browser', value: 'Chrome 120' },
    ],
    user: { id: 'u1', email: 'jane@example.com', username: 'jane', ip_address: '10.0.0.1', name: 'Jane', geo: {} },
    contexts: {
      os: { name: 'macOS', version: '15.1', type: 'os' },
      browser: { name: 'Chrome', version: '120', type: 'browser' },
      runtime: { name: 'node', version: '24.1.0', type: 'runtime' },
      device: { family: 'Mac', model: 'MacBookPro18,1', arch: 'arm64', type: 'device' },
    },
    release: { version: 'web@1.2.3+abcdef', shortVersion: '1.2.3' },
    entries,
    sdk: { name: 'sentry.javascript.browser', version: '8.0.0' },
    _meta: { entries: {} },
    packages: { react: '19.0.0' },
    sdkUpdates: [{ type: 'updateSdk' }],
    previousEventID: 'b'.repeat(32),
    nextEventID: null,
    ...overrides,
  };
}

/**
 * `GET organizations/{org}/issues/{id}/tags/` response as Sentry returns it: topValues with name/key/dates, totalValues is
 * events with the tag (more than the top sum). values: [[value, count]…]; the value name (user) is the third element.
 */
export function tagFixture(key, values, { name = key, totalValues } = {}) {
  const sum = values.reduce((n, [, c]) => n + c, 0);
  return {
    key,
    name,
    uniqueValues: values.length,
    totalValues: totalValues ?? sum,
    topValues: values.map(([value, count, label]) => ({
      key,
      name: label ?? value,
      value,
      count,
      lastSeen: '2026-12-16T10:00:00Z',
      firstSeen: '2026-12-01T10:00:00Z',
    })),
  };
}

/**
 * `GET organizations/{org}/events-stats/` response with two yAxis: the key is the axis expression, a point is [seconds, [{ count }]].
 * An empty bucket has the value [] (as Sentry returns it). events/users: number arrays, consecutive with step stepSec from start.
 */
export function statsFixture(events, users, { start = 1_765_000_000, stepSec = 3600 } = {}) {
  const axis = (values) => ({
    data: values.map((count, i) => [start + i * stepSec, count === 0 ? [] : [{ count }]]),
    start,
    end: start + values.length * stepSec,
  });
  return { 'count()': axis(events), 'count_unique(user)': axis(users) };
}

export function memberFixture(n, overrides = {}) {
  const id = String(40 + n);
  return {
    id: String(900 + n),
    email: `user${n}@example.com`,
    name: `User ${n}`,
    role: 'member',
    pending: false,
    expired: false,
    user: { id, name: `User ${n}`, username: `user${n}`, email: `user${n}@example.com`, avatarUrl: 'x' },
    ...overrides,
  };
}

/** A team as in `GET organizations/{org}/teams/`. */
export function teamFixture(n, overrides = {}) {
  return { id: String(70 + n), slug: `team-${n}`, name: `Team ${n}`, memberCount: n, isMember: true, ...overrides };
}

/**
 * Stateful issues: `GET …/issues/{id}/` returns the current state, `PUT …/issues/?id=…` applies the body to the listed
 * ids (as Sentry does: assignedTo `user:<id>`/`team:<id>`/'' → actor, status → substatus). A PUT without id changes nothing,
 * but is written to the request log, which the tests check. → { issues: Map }.
 */
export function issueStore(sentry, { org = 'acme', issues = [], members = [], teams = [] } = {}) {
  const map = new Map(issues.map((it) => [it.id, structuredClone(it)]));
  const base = `/api/0/organizations/${org}/issues/`;
  for (const id of map.keys()) {
    sentry.route(`GET ${base}${id}/`, () => ({ body: map.get(id) }));
  }
  const actor = (v) => {
    const [type, id] = v.split(':');
    if (type === 'user') {
      const m = members.find((x) => x.user?.id === id);
      return { type: 'user', id, name: m?.user.name ?? 'Someone', email: m?.email ?? '' };
    }
    const t = teams.find((x) => x.id === id);
    return { type: 'team', id, name: t?.slug ?? 'team' };
  };
  sentry.route(`PUT ${base}`, (req) => {
    const body = JSON.parse(req.body || '{}');
    const ids = req.query.getAll('id');
    for (const id of ids) {
      const it = map.get(id);
      if (!it) {
        continue;
      }
      if (body.status) {
        it.status = body.status;
        it.statusDetails = body.statusDetails ?? {};
        it.substatus =
          body.substatus ??
          (body.status === 'unresolved'
            ? 'ongoing'
            : body.status === 'ignored'
              ? 'archived_until_condition_met'
              : null);
      }
      if (body.assignedTo !== undefined) {
        it.assignedTo = body.assignedTo ? actor(body.assignedTo) : null;
      }
      for (const k of ['isBookmarked', 'hasSeen']) {
        if (body[k] !== undefined) {
          it[k] = body[k];
        }
      }
    }
    // Sentry answers with the applied fields only, not issues.
    return { body: { ...body, ...(body.assignedTo ? { assignedTo: actor(body.assignedTo) } : {}) } };
  });
  return { issues: map };
}
