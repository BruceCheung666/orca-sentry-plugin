// Список issues, карточка (issues.get, issues.event) и справочники фильтров; подключение — через resolveConnection.
import { SentryError } from './errors.mjs';
import { REQUESTS } from './protocol.mjs';
import { orgPath, request } from './sentry-api.mjs';
import { toRelease, trimEvent } from './trim-event.mjs';

export const ISSUES_LIMIT = 50;
export const DEFAULT_QUERY = 'is:unresolved';
export const DEFAULT_PERIOD = '24h';
export const LOOKUP_TTL_MS = 60_000;
export const SORTS = ['date', 'new', 'freq', 'user'];
// Справочник проектов пагинирован; больше 10 страниц по 100 в селект всё равно не влезет.
const MAX_PROJECT_PAGES = 10;
export const EVENT_ALIASES = ['latest', 'oldest', 'recommended'];
const MAX_ISSUE_TAGS = 100;
// id и eventId идут в путь запроса — только безопасный алфавит (числовой id/shortId, hex-id события).
// Сплошные точки ('.', '..') new URL схлопнул бы как сегмент пути — запрещены.
const ISSUE_ID = /^(?!\.+$)[\w.-]{1,64}$/;
const EVENT_ID = /^[0-9a-f-]{8,64}$/i;

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const strOrNull = (v) => (v == null ? null : String(v));
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(String).filter(Boolean);

function actor(a) {
  if (!a || typeof a !== 'object') {
    return null;
  }
  return { type: str(a.type), id: str(a.id), name: str(a.name || a.email) };
}

// Ключ stats равен groupStatsPeriod (не передаём → '24h'); иной ключ — на случай другого сервера.
function sparkline(stats) {
  const series = stats && typeof stats === 'object' ? (stats['24h'] ?? Object.values(stats)[0]) : null;
  if (!Array.isArray(series)) {
    return [];
  }
  return series.filter((p) => Array.isArray(p) && p.length >= 2).map(([ts, n]) => [Number(ts) || 0, Number(n) || 0]);
}

/** Элемент ответа Sentry → только поля контракта issues.list (сырой объект наружу не уходит). */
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

/** Детали issue → поля контракта issues.get: как в списке, без level/stats, плюс релизы и ключи тегов. */
export function toIssueDetails(it, conn) {
  const { level: _level, stats: _stats, ...base } = toIssue(it, conn);
  return {
    ...base,
    firstRelease: toRelease(it?.firstRelease),
    lastRelease: toRelease(it?.lastRelease),
    tags: (Array.isArray(it?.tags) ? it.tags.slice(0, MAX_ISSUE_TAGS) : []).map((t) => ({
      key: str(t?.key),
      name: str(t?.name || t?.key),
      totalValues: Number(t?.totalValues) || 0,
    })),
  };
}

function issueId(id) {
  const s = str(id);
  if (!ISSUE_ID.test(s)) {
    throw new SentryError(`Invalid issue id: ${s.slice(0, 40)}`);
  }
  return s;
}

export function createIssues(connections, { now = Date.now } = {}) {
  const cache = new Map(); // `${kind}|${conn.id}|${url}|${org}` -> { at, data }

  // Ключ включает url/org: правка подключения с тем же id не отдаёт справочник старой org.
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
      // Пустая строка — «все issues», её передаём как есть; только отсутствие query → is:unresolved.
      query: input.query === undefined || input.query === null ? DEFAULT_QUERY : str(input.query),
      project: list(input.project),
      environment: list(input.environment),
      statsPeriod,
      sort,
      limit: ISSUES_LIMIT,
      cursor: input.cursor ? str(input.cursor) : undefined,
    };
    const res = await request(conn, orgPath(conn.org, 'issues/'), { query });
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

  // prev/next в ответе нужны навигации — collapse=adjacentEvents не передаём.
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

  return { issues, projects, environments, issue, event };
}

/** Регистрирует issues.list/get/event, projects.list, environments.list поверх API подключений (registerConnections). */
export function registerIssues(_orca, handle, connections, options) {
  const s = createIssues(connections, options);
  handle(REQUESTS.issuesList, (input) => s.issues(input ?? {}));
  handle(REQUESTS.projectsList, (input) => s.projects(input ?? {}));
  handle(REQUESTS.environmentsList, (input) => s.environments(input ?? {}));
  handle(REQUESTS.issuesGet, (input) => s.issue(input ?? {}));
  handle(REQUESTS.issuesEvent, (input) => s.event(input ?? {}));
  return s;
}
