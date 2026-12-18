// A fake Sentry for the listing screenshots: the org-scoped API the plugin calls, answering from demo-data.mjs.
// Listens on 127.0.0.1 only. Standalone: `node tools/screenshots/fake-sentry.mjs [port]` prints the URL and runs until killed.
import { pathToFileURL } from 'node:url';
import {
  eventFixture,
  issueFixture,
  issueStore,
  memberFixture,
  startFakeSentry,
  statsFixture,
  tagFixture,
  teamFixture,
} from '../../tests/helpers/fake-sentry.mjs';
import {
  DAY,
  ENVIRONMENTS,
  HOUR,
  ISSUES,
  MIN,
  ORG,
  PEOPLE,
  PROJECTS,
  TEAMS,
  TOKENS,
  releasesOf,
} from './demo-data.mjs';

const PERIOD_UNITS = { m: MIN, h: HOUR, d: DAY, w: 7 * DAY };
const periodMs = (period = '24h') => {
  const m = /^(\d+)([mhdw])$/.exec(period);
  return m ? Number(m[1]) * PERIOD_UNITS[m[2]] : DAY;
};

// Relative bar heights over the period, per `shape`; the pseudo-random jitter is seeded by the short id so reruns match.
const SHAPES = {
  spike: (x) => 0.15 + 3.2 * Math.exp(-(((x - 0.82) / 0.07) ** 2)),
  rising: (x) => 0.2 + x ** 2.2,
  noisy: (x) => 0.9 + 0.25 * Math.sin(x * 9),
  flat: () => 0.5,
};

function seededRandom(seed) {
  let s = [...seed].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** `buckets` integers following the issue's shape that add up to `total`. */
export function series(issue, buckets, total) {
  const rand = seededRandom(issue.short);
  const raw = Array.from({ length: buckets }, (_, i) => SHAPES[issue.shape](i / (buckets - 1)) * (0.85 + 0.3 * rand()));
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  return raw.map((v) => Math.round((v / sum) * total));
}

const hexId = (n, i) =>
  `${n.toString(16).padStart(8, '0')}${'a1b2c3d4e5f60718293a4b5c'.slice(0, 24 - String(i).length)}${i}`.slice(0, 32);

const crumbsFallback = [
  ['http', 'info', 'GET /api/health [200]', { url: '/api/health', status_code: 200 }],
  ['query', 'info', 'SELECT id FROM orders WHERE id = ?', null],
  ['log', 'warning', 'retrying after transient failure', null],
];

/** Starts the fake. → { url, port, org, tokens, issueId(shortId), close() }. */
export async function startDemoSentry({ port = 0, now = Date.now() } = {}) {
  const iso = (msAgo) => new Date(now - msAgo).toISOString();
  const projectBySlug = (slug) => PROJECTS.find((p) => p.slug === slug);

  const members = PEOPLE.map((p, i) =>
    memberFixture(i + 1, {
      name: p.name,
      email: p.email,
      user: { id: p.userId, name: p.name, username: p.username, email: p.email },
    }),
  );
  const teams = TEAMS.map((t, i) => teamFixture(i + 1, { slug: t.slug, name: t.slug }));
  const me = { id: PEOPLE[0].userId, name: PEOPLE[0].name, username: PEOPLE[0].username, email: PEOPLE[0].email };
  const actorOf = (ref) => {
    if (!ref) {
      return null;
    }
    const [kind, index] = ref.split(':');
    if (kind === 'user') {
      const p = PEOPLE[Number(index)];
      return { type: 'user', id: p.userId, name: p.name, email: p.email };
    }
    const t = teams[Number(index)];
    return { type: 'team', id: t.id, name: t.slug };
  };

  const entries = ISSUES.map((spec, i) => {
    const n = i + 1;
    const id = String(5100 + n * 7);
    const project = projectBySlug(spec.project);
    const [firstRelease, lastRelease] = releasesOf(spec.project);
    const issue = issueFixture(n, {
      id,
      shortId: spec.short,
      title: `${spec.type}: ${spec.value}`,
      culprit: spec.culprit,
      permalink: `https://sentry.example.com/organizations/${ORG.slug}/issues/${id}/`,
      level: spec.level,
      status: spec.status,
      substatus: spec.substatus,
      platform: spec.platform,
      priority: spec.priority,
      project: { id: project.id, name: project.name, slug: project.slug, platform: project.platform },
      metadata: { type: spec.type, value: spec.value },
      assignedTo: actorOf(spec.assignee),
      isBookmarked: !!spec.bookmarked,
      isSubscribed: false,
      hasSeen: spec.seen ?? true,
      isUnhandled: spec.unhandled,
      count: String(spec.events),
      userCount: spec.users,
      firstSeen: iso(spec.first),
      lastSeen: iso(spec.last),
      firstRelease: { version: `${spec.project}@${firstRelease}`, shortVersion: firstRelease },
      lastRelease: { version: `${spec.project}@${lastRelease}`, shortVersion: lastRelease },
      tags: Object.keys(spec.tags).map((key) => ({ key, name: key, totalValues: spec.events })),
      issueCategory: 'error',
      numComments: 0,
      stats: {},
    });
    return { spec, id, issue, project, releaseVersion: lastRelease };
  });
  const byId = new Map(entries.map((e) => [e.id, e]));

  function buildEvent(entry, which) {
    const { spec, id, project, releaseVersion } = entry;
    const ids = [hexId(Number(id), 1), hexId(Number(id), 2), hexId(Number(id), 3)];
    const at = which === 'latest' ? 2 : which === 'oldest' ? 0 : Math.max(0, ids.indexOf(which));
    const when = [spec.first + 3 * HOUR, Math.round((spec.first + spec.last) / 2), spec.last][at];
    const release = `${spec.project}@${releaseVersion}`;
    const browser = spec.platform === 'javascript';
    const runtime = spec.platform === 'python' ? ['CPython', '3.12.4'] : ['node', '22.5.1'];
    const frames = spec.frames.map((f) => ({
      filename: f.file,
      absPath: f.file,
      module: f.file.replace(/\.[a-z]+$/, '').replace(/\//g, '.'),
      function: f.fn,
      lineNo: f.line,
      colNo: f.col,
      inApp: f.inApp,
      context: f.ctx.map((text, k) => [f.line - 2 + k, text]),
      platform: null,
      trust: null,
      errors: null,
    }));
    const exception = {
      type: 'exception',
      data: {
        values: [
          {
            type: spec.type,
            value: spec.value,
            mechanism: { type: spec.unhandled ? 'onerror' : 'generic', handled: !spec.unhandled },
            stacktrace: { frames, registers: null },
          },
        ],
        hasSystemFrames: true,
      },
    };
    const crumbs = spec.crumbs ?? crumbsFallback;
    const breadcrumbs = {
      type: 'breadcrumbs',
      data: {
        values: crumbs.map(([category, level, message, data], k) => ({
          type: category === 'navigation' ? 'navigation' : 'default',
          category,
          level,
          message,
          timestamp: new Date(now - when + (k - crumbs.length) * 1800).toISOString(),
          data,
          event_id: null,
        })),
      },
    };
    const eventEntries = [exception, breadcrumbs];
    if (spec.request) {
      eventEntries.push({
        type: 'request',
        data: { ...spec.request, query: [], fragment: '', data: null, cookies: [], env: {}, inferredContentType: null },
      });
    }
    return {
      ...eventFixture({ id: ids[at], platform: spec.platform, frames: 1 }),
      id: ids[at],
      eventID: ids[at],
      groupID: id,
      projectID: project.id,
      size: 4800,
      title: `${spec.type}: ${spec.value}`,
      message: '',
      platform: spec.platform,
      culprit: spec.culprit,
      dateCreated: iso(when),
      dateReceived: iso(when - 400),
      tags: [
        { key: 'environment', value: 'production' },
        { key: 'level', value: spec.level },
        ...(browser
          ? [
              { key: 'browser', value: 'Chrome 126' },
              { key: 'os', value: 'macOS' },
              { key: 'url', value: 'https://shop.example.com/cart' },
            ]
          : [{ key: 'runtime', value: `${runtime[0]} ${runtime[1]}` }]),
        { key: 'release', value: release },
      ],
      user: browser
        ? { id: '1042', username: 'customer-1042', email: 'customer@example.com', ip_address: '203.0.113.7', geo: {} }
        : {},
      contexts: browser
        ? {
            browser: { name: 'Chrome', version: '126.0.0', type: 'browser' },
            os: { name: 'macOS', version: '14.5', type: 'os' },
            device: { family: 'Mac', arch: 'arm64', type: 'device' },
          }
        : { runtime: { name: runtime[0], version: runtime[1], type: 'runtime' } },
      release: { version: release, shortVersion: releaseVersion },
      entries: eventEntries,
      sdk: {
        name: browser
          ? 'sentry.javascript.react'
          : spec.platform === 'python'
            ? 'sentry.python'
            : 'sentry.javascript.node',
        version: '8.20.0',
      },
      previousEventID: at > 0 ? ids[at - 1] : null,
      nextEventID: at < 2 ? ids[at + 1] : null,
    };
  }

  const sentry = await startFakeSentry({}, { port });
  const store = issueStore(sentry, { org: ORG.slug, issues: entries.map((e) => e.issue), members, teams });
  const org = `/api/0/organizations/${ORG.slug}`;
  const scopesOf = (req) =>
    Object.values(TOKENS).find((t) => req.headers.authorization === `Bearer ${t.value}`)?.scopes;
  // Unknown or missing tokens get Sentry's 401, so a wrong token in the plugin shows an honest error.
  const route = (key, fn) =>
    sentry.route(key, (req) => (scopesOf(req) ? fn(req) : { status: 401, body: { detail: 'Invalid token' } }));

  route('GET /api/0/', (req) => ({ body: { version: '0', user: me, auth: { scopes: scopesOf(req) } } }));
  route('GET /api/0/users/me/', () => ({ body: me }));
  route(`GET ${org}/`, () => ({ body: ORG }));
  route(`GET ${org}/projects/`, () => ({ body: PROJECTS }));
  route(`GET ${org}/environments/`, () => ({ body: ENVIRONMENTS.map((name, i) => ({ id: String(i + 1), name })) }));
  route(`GET ${org}/members/`, () => ({ body: members }));
  route(`GET ${org}/teams/`, () => ({ body: teams }));

  // The list reads the store (actions applied by PUT show up) and supports the filters the plugin sends:
  // project ids, `is:<status>` and free text in the title/culprit; no cursor paging (everything fits one page).
  route(`GET ${org}/issues/`, (req) => {
    const projectIds = req.query.getAll('project');
    const sort = req.query.get('sort') || 'date';
    const period = req.query.get('statsPeriod') || '24h';
    const query = (req.query.get('query') || '').toLowerCase();
    const status = /\bis:(\w+)/.exec(query)?.[1];
    const text = query.replace(/\b(is|assigned|level):\w+/g, '').trim();
    const sortKey =
      { date: (s) => -s.last, new: (s) => -s.first, freq: (s) => s.events, user: (s) => s.users }[sort] ??
      ((s) => -s.last);
    const rows = entries
      .filter((e) => projectIds.length === 0 || projectIds.includes('-1') || projectIds.includes(e.project.id))
      .filter((e) => !status || store.issues.get(e.id).status === (status === 'archived' ? 'ignored' : status))
      .filter((e) => !text || `${e.issue.title} ${e.issue.culprit}`.toLowerCase().includes(text))
      .sort((a, b) => sortKey(b.spec) - sortKey(a.spec));
    const buckets = 24;
    const span = periodMs(period);
    const body = rows.map((e) => {
      const inPeriod = Math.max(1, Math.round(e.spec.events * Math.min(1, span / e.spec.first)));
      const points = series(e.spec, buckets, inPeriod).map((count, i) => [
        Math.floor((now - span + (i * span) / buckets) / 1000),
        count,
      ]);
      return { ...store.issues.get(e.id), stats: { [period]: points } };
    });
    return { body };
  });

  for (const e of entries) {
    for (const alias of ['latest', 'oldest', 'recommended', ...[1, 2, 3].map((i) => hexId(Number(e.id), i))]) {
      route(`GET ${org}/issues/${e.id}/events/${alias}/`, () => ({
        body: buildEvent(e, alias === 'recommended' ? 'latest' : alias),
      }));
    }
    route(`GET ${org}/issues/${e.id}/tags/`, () => ({
      body: Object.entries(e.spec.tags).map(([key, values]) => tagFixture(key, values, { totalValues: e.spec.events })),
    }));
  }
  // Replace issueStore's own (unauthenticated) detail routes with authenticated ones; its PUT stays as is.
  for (const e of entries) {
    route(`GET ${org}/issues/${e.id}/`, () => ({ body: store.issues.get(e.id) }));
  }

  const issueOfQuery = (req) => byId.get(/issue\.id:(\d+)/.exec(req.query.get('query') || '')?.[1]) ?? entries[0];
  route(`GET ${org}/events-stats/`, (req) => {
    const { spec } = issueOfQuery(req);
    const span = periodMs(req.query.get('statsPeriod') || '24h');
    const buckets = 48;
    const total = Math.max(1, Math.round(spec.events * Math.min(1, span / spec.first)));
    const events = series(spec, buckets, total);
    const users = events.map((c) => Math.round(c * (spec.users / Math.max(1, spec.events)) * 1.1));
    return {
      body: statsFixture(events, users, {
        start: Math.floor((now - span) / 1000),
        stepSec: Math.round(span / buckets / 1000),
      }),
    };
  });
  route(`GET ${org}/events/`, (req) => {
    const { spec } = issueOfQuery(req);
    return { body: { data: [{ 'count()': spec.events, 'count_unique(user)': spec.users }], meta: {} } };
  });

  return {
    url: sentry.url,
    port: Number(new URL(sentry.url).port),
    org: ORG.slug,
    tokens: TOKENS,
    issueId: (short) => entries.find((e) => e.spec.short === short)?.id ?? null,
    close: sentry.close,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fake = await startDemoSentry({ port: Number(process.argv[2] || 0) });
  console.log(`fake sentry ${fake.url} org=${fake.org}`);
  process.on('SIGINT', () => fake.close().then(() => process.exit(0)));
}
