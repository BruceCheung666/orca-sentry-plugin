// Issue list, card (issues.get, issues.event, issues.tags, issues.stats) and filter lookups; the connection comes via resolveConnection.
import { SentryError } from './errors.mjs';
import { REQUESTS } from './protocol.mjs';
import { orgPath, request } from './sentry-api.mjs';
import { toRelease, trimEvent } from './trim-event.mjs';

// Page size of the official Sentry UI; 50 rows with sparkline stats were too slow for some self-hosted hosts (ORC-58).
export const ISSUES_LIMIT = 25;
// The issue list (and the new-issues poll) is the heaviest Sentry query: more room than the 15 s default.
// The panel timeouts (panel/core/queries.js) must stay at least 5 s above this.
export const LIST_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_QUERY = 'is:unresolved';
export const DEFAULT_PERIOD = '24h';
export const LOOKUP_TTL_MS = 60_000;
export const SORTS = ['date', 'new', 'freq', 'user'];
// The projects lookup is paginated; more than 10 pages of 100 would not fit into the select anyway.
const MAX_PROJECT_PAGES = 10;
export const EVENT_ALIASES = ['latest', 'oldest', 'recommended'];
const MAX_ISSUE_TAGS = 100;
// Trimming issues.tags: the card does not need hundreds of keys and values, and value strings (url, user) can be long.
export const MAX_TAG_DIST_TAGS = 20;
export const MAX_TAG_DIST_VALUES = 10;
export const MAX_TAG_DIST_STRING = 200;
// Trimming issues.stats: series ≤ 200 points; the period stays within Sentry retention (90 days).
export const MAX_STATS_POINTS = 200;
const MAX_STATS_SECONDS = 90 * 86400;
const PERIOD_UNIT = { m: 60, h: 3600, d: 86400, w: 604800 };
// Interval steps by period length: [up to, Sentry interval]; 1h → 5m, 24h → 1h, 7d → 6h, 14d → 12h, 30d/90d → 1d.
const STATS_INTERVALS = [
  [2 * 3600, '5m'],
  [48 * 3600, '1h'],
  [7 * 86400, '6h'],
  [14 * 86400, '12h'],
  [Infinity, '1d'],
];
// id and eventId go into the request path, so only a safe alphabet (numeric id/shortId, hex event id).
// Pure dots ('.', '..') would be collapsed by new URL as a path segment, so they are forbidden.
const ISSUE_ID = /^(?!\.+$)[\w.-]{1,64}$/;
const EVENT_ID = /^[0-9a-f-]{8,64}$/i;

export const MAX_GROUP_IDS = 100;
const GROUP_ID = /^\d{1,20}$/;

/** `ids` input of issues.list → numeric issue ids for the `group` parameter (none → not passed). */
export function groupIds(v) {
  const ids = list(v);
  if (ids.length > MAX_GROUP_IDS || !ids.every((id) => GROUP_ID.test(id))) {
    throw new SentryError(`ids must be at most ${MAX_GROUP_IDS} numeric issue ids`, { errorCode: 'invalid_params' });
  }
  return ids;
}

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const strOrNull = (v) => (v == null ? null : String(v));
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(String).filter(Boolean);

function actor(a) {
  if (!a || typeof a !== 'object') {
    return null;
  }
  return { type: str(a.type), id: str(a.id), name: str(a.name || a.email) };
}

// The stats key equals groupStatsPeriod (not passed → '24h'); any other key is for a different server.
function sparkline(stats) {
  const series = stats && typeof stats === 'object' ? (stats['24h'] ?? Object.values(stats)[0]) : null;
  if (!Array.isArray(series)) {
    return [];
  }
  return series.filter((p) => Array.isArray(p) && p.length >= 2).map(([ts, n]) => [Number(ts) || 0, Number(n) || 0]);
}

/** Sentry response item → issues.list contract fields only (the raw object never goes out). */
export function toIssue(it, conn) {
  const id = str(it?.id);
  return {
    id,
    shortId: str(it?.shortId),
    title: str(it?.title),
    culprit: str(it?.culprit),
    level: str(it?.level),
    status: str(it?.status),
    substatus: strOrNull(it?.substatus),
    priority: strOrNull(it?.priority),
    project: { id: str(it?.project?.id), slug: str(it?.project?.slug) },
    count: Number(it?.count) || 0,
    userCount: Number.isFinite(it?.userCount) ? it.userCount : Number(it?.userCount) || 0,
    firstSeen: strOrNull(it?.firstSeen),
    lastSeen: strOrNull(it?.lastSeen),
    assignedTo: actor(it?.assignedTo),
    isBookmarked: it?.isBookmarked === true,
    hasSeen: it?.hasSeen === true,
    permalink:
      typeof it?.permalink === 'string' && it.permalink
        ? it.permalink
        : `${conn.url}/organizations/${encodeURIComponent(conn.org)}/issues/${encodeURIComponent(id)}/`,
    stats: sparkline(it?.stats),
  };
}

/** Issue details → issues.get contract fields: as in the list, without level/stats, plus releases and tag keys. */
export function toIssueDetails(it, conn) {
  const { level: _level, stats: _stats, ...base } = toIssue(it, conn);
  return {
    ...base,
    category: strOrNull(it?.issueCategory || it?.category),
    firstRelease: toRelease(it?.firstRelease),
    lastRelease: toRelease(it?.lastRelease),
    tags: (Array.isArray(it?.tags) ? it.tags.slice(0, MAX_ISSUE_TAGS) : []).map((t) => ({
      key: str(t?.key),
      name: str(t?.name || t?.key),
      totalValues: Number(t?.totalValues) || 0,
    })),
  };
}

// Truncation does not split a surrogate pair: a dangling high surrogate is invalid in JSON/UTF-8.
function cut(v) {
  const s = str(v).slice(0, MAX_TAG_DIST_STRING);
  return /[\uD800-\uDBFF]$/.test(s) ? s.slice(0, -1) : s;
}

// Display order as in web Sentry; browser.name/os.name are the same tags in newer SDKs. The rest go by reach.
// The worker sets the order before the MAX_TAG_DIST_TAGS cut: for an issue with 30+ tags the important ones do not drop out; the panel renders as received.
const TAG_RANK = new Map(
  [['environment'], ['release'], ['browser', 'browser.name'], ['os', 'os.name'], ['url'], ['user']].flatMap((keys, i) =>
    keys.map((k) => [k, i]),
  ),
);
const tagRank = (key) => TAG_RANK.get(key) ?? TAG_RANK.size;

/** `…/issues/{id}/tags/` response → { tags: [{ key, name, totalValues, top: [{ value, count }] }] }: no empty ones, in display order. */
export function toTagDistribution(data) {
  const tags = [];
  for (const tg of Array.isArray(data) ? data : []) {
    const top = (Array.isArray(tg?.topValues) ? tg.topValues : [])
      .map((v) => ({ value: cut(v?.name || v?.value), count: Number(v?.count) || 0 }))
      .filter((v) => v.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, MAX_TAG_DIST_VALUES);
    if (top.length === 0 || !tg?.key) {
      continue;
    }
    const sum = top.reduce((n, v) => n + v.count, 0);
    tags.push({
      key: cut(tg.key),
      name: cut(tg.name || tg.key),
      // totalValues is events with the tag; without it (or below the top sum) shares are computed from the top sum.
      totalValues: Math.max(Number(tg.totalValues) || 0, sum),
      top,
    });
  }
  tags.sort((a, b) => tagRank(a.key) - tagRank(b.key) || b.totalValues - a.totalValues);
  return { tags: tags.slice(0, MAX_TAG_DIST_TAGS) };
}

// Platform issues (performance, cron, feedback…) live in issue-platform; everything else (and uncategorized) is errors.
const ERROR_CATEGORIES = new Set(['error', '']);

/** Period `<n><m|h|d|w>` → { period, interval } for events-stats; an empty value means 24h. */
export function statsInterval(value) {
  const period = value == null || value === '' ? DEFAULT_PERIOD : str(value);
  const m = /^(\d{1,4})([mhdw])$/.exec(period);
  const seconds = m ? Number(m[1]) * PERIOD_UNIT[m[2]] : 0;
  if (seconds <= 0 || seconds > MAX_STATS_SECONDS) {
    throw new SentryError(`Invalid period: ${period.slice(0, 40)}`);
  }
  return { period, interval: STATS_INTERVALS.find(([upTo]) => seconds <= upTo)[1] };
}

// events-stats point: [seconds, [{ count }]]; non-numeric and incomplete ones are dropped, the series is cut from the end (fresh matters more).
function toSeries(series) {
  const points = (Array.isArray(series?.data) ? series.data : [])
    .filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])))
    .map((p) => [Number(p[0]), Math.max(0, Number(p[1]?.[0]?.count) || 0)]);
  return points.slice(-MAX_STATS_POINTS);
}

const finiteOrNull = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);

function issueId(id) {
  const s = str(id);
  if (!ISSUE_ID.test(s)) {
    throw new SentryError(`Invalid issue id: ${s.slice(0, 40)}`);
  }
  return s;
}

export function createIssues(connections, { now = Date.now } = {}) {
  const cache = new Map(); // `${kind}|${conn.id}|${url}|${org}` -> { at, data }

  // The key includes url/org: editing a connection with the same id must not serve the old org's lookup.
  async function cached(kind, conn, load) {
    const key = `${kind}|${conn.id}|${conn.url}|${conn.org}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < LOOKUP_TTL_MS) {
      return hit.data;
    }
    const data = await load();
    cache.set(key, { at: now(), data });
    return data;
  }

  async function issues(input = {}) {
    const conn = await connections.resolveConnection(input);
    const sort = input.sort ?? 'date';
    if (!SORTS.includes(sort)) {
      throw new SentryError(`Unknown sort: ${str(sort).slice(0, 40)}`);
    }
    const statsPeriod = input.statsPeriod ?? DEFAULT_PERIOD;
    if (!/^\d{1,4}[mhdw]$/.test(statsPeriod)) {
      throw new SentryError(`Invalid period: ${str(statsPeriod).slice(0, 40)}`);
    }
    const query = {
      // An empty string means "all issues" and is passed as is; only a missing query → is:unresolved.
      query: input.query === undefined || input.query === null ? DEFAULT_QUERY : str(input.query),
      project: list(input.project),
      environment: list(input.environment),
      // "Linked" view (ORC-48): only these issues; the same endpoint, `group` is its repeated id parameter.
      group: groupIds(input.ids),
      statsPeriod,
      sort,
      limit: ISSUES_LIMIT,
      cursor: input.cursor ? str(input.cursor) : undefined,
    };
    const res = await request(conn, orgPath(conn.org, 'issues/'), { query, timeoutMs: LIST_REQUEST_TIMEOUT_MS });
    const items = Array.isArray(res.data) ? res.data.map((it) => toIssue(it, conn)) : [];
    return { items, next: res.next?.results ? { cursor: res.next.cursor } : null };
  }

  async function projects(input = {}) {
    const conn = await connections.resolveConnection(input);
    return cached('projects', conn, async () => {
      const out = [];
      let cursor;
      for (let page = 0; page < MAX_PROJECT_PAGES; page++) {
        const res = await request(conn, orgPath(conn.org, 'projects/'), { query: { per_page: 100, cursor } });
        for (const p of Array.isArray(res.data) ? res.data : []) {
          out.push({
            id: str(p?.id),
            slug: str(p?.slug),
            name: str(p?.name || p?.slug),
            platform: strOrNull(p?.platform),
          });
        }
        if (!res.next?.results) {
          break;
        }
        cursor = res.next.cursor;
      }
      return out;
    });
  }

  async function environments(input = {}) {
    const conn = await connections.resolveConnection(input);
    return cached('environments', conn, async () => {
      const res = await request(conn, orgPath(conn.org, 'environments/'), { query: { visibility: 'visible' } });
      return (Array.isArray(res.data) ? res.data : []).map((e) => ({ id: str(e?.id), name: str(e?.name) }));
    });
  }

  async function issue(input = {}) {
    const id = issueId(input.id);
    const conn = await connections.resolveConnection(input);
    const res = await request(conn, orgPath(conn.org, `issues/${encodeURIComponent(id)}/`));
    return toIssueDetails(res.data, conn);
  }

  // prev/next in the response are needed for navigation, so collapse=adjacentEvents is not passed.
  async function event(input = {}) {
    const id = issueId(input.id);
    const eventId = input.eventId == null || input.eventId === '' ? 'latest' : str(input.eventId);
    if (!EVENT_ALIASES.includes(eventId) && !EVENT_ID.test(eventId)) {
      throw new SentryError(`Invalid event id: ${eventId.slice(0, 40)}`);
    }
    const conn = await connections.resolveConnection(input);
    const path = `issues/${encodeURIComponent(id)}/events/${encodeURIComponent(eventId)}/`;
    const res = await request(conn, orgPath(conn.org, path));
    return trimEvent(res.data);
  }

  async function tags(input = {}) {
    const id = issueId(input.issueId);
    const conn = await connections.resolveConnection(input);
    const res = await request(conn, orgPath(conn.org, `issues/${encodeURIComponent(id)}/tags/`));
    return toTagDistribution(res.data);
  }

  // Two yAxis in one events-stats → response `{ 'count()': {data}, 'count_unique(user)': {data} }`. Unique
  // users do not add up across buckets, so the totals come from a second events/ request (its failure does not break the chart).
  async function stats(input = {}) {
    const id = issueId(input.issueId);
    const { period, interval } = statsInterval(input.statsPeriod);
    const dataset = ERROR_CATEGORIES.has(str(input.issueCategory)) ? 'errors' : 'issuePlatform';
    const conn = await connections.resolveConnection(input);
    // A numeric id is issue.id, otherwise a short id (PROJ-1A); the id alphabet is checked by issueId().
    const query = /^\d+$/.test(id) ? `issue.id:${id}` : `issue:${id}`;
    const common = { query, statsPeriod: period, project: -1, dataset };
    const [res, totals] = await Promise.all([
      request(conn, orgPath(conn.org, 'events-stats/'), {
        // partial: without it Sentry cuts off the current unfilled bucket, so a fresh issue has no bars.
        query: { ...common, interval, partial: 1, yAxis: ['count()', 'count_unique(user)'] },
      }),
      request(conn, orgPath(conn.org, 'events/'), {
        query: { ...common, field: ['count()', 'count_unique(user)'], per_page: 1 },
      }).catch(() => null),
    ]);
    const events = toSeries(res.data?.['count()']);
    const users = toSeries(res.data?.['count_unique(user)']);
    const row = Array.isArray(totals?.data?.data) ? totals.data.data[0] : null;
    return {
      period,
      interval,
      events,
      users,
      totals: {
        events: finiteOrNull(row?.['count()']) ?? events.reduce((n, p) => n + p[1], 0),
        users: finiteOrNull(row?.['count_unique(user)']),
      },
    };
  }

  return { issues, projects, environments, issue, event, tags, stats };
}

/** Registers issues.list/get/event/tags/stats, projects.list, environments.list on top of the connections API (registerConnections). */
export function registerIssues(_orca, handle, connections, options) {
  const s = createIssues(connections, options);
  handle(REQUESTS.issuesList, (input) => s.issues(input ?? {}));
  handle(REQUESTS.projectsList, (input) => s.projects(input ?? {}));
  handle(REQUESTS.environmentsList, (input) => s.environments(input ?? {}));
  handle(REQUESTS.issuesGet, (input) => s.issue(input ?? {}));
  handle(REQUESTS.issuesEvent, (input) => s.event(input ?? {}));
  handle(REQUESTS.issuesTags, (input) => s.tags(input ?? {}));
  handle(REQUESTS.issuesStats, (input) => s.stats(input ?? {}));
  return s;
}
