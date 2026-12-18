// Issue actions (issues.update is the only mutation point) and lookups for Assign: members, teams, "me".
import { SentryError } from './errors.mjs';
import { toIssueDetails } from './issues.mjs';
import { EVENTS, REQUESTS } from './protocol.mjs';
import { orgPath, request } from './sentry-api.mjs';

export const ACTIONS_LOOKUP_TTL_MS = 5 * 60_000;
// The UI sends one issue; Sentry accepts up to 1000 ids, but we re-read each after the PUT, so keep a modest cap.
export const MAX_UPDATE_IDS = 25;
const MAX_LOOKUP_PAGES = 10;
const READBACK_CONCURRENCY = 4;
// In the PUT, `id` goes as a query parameter: only a numeric group id; Sentry would reject a shortId or junk with 400.
const GROUP_ID = /^\d{1,20}$/;
const STATUSES = ['resolved', 'unresolved', 'ignored'];
const SUBSTATUSES = ['archived_until_escalating', 'archived_forever'];
const ASSIGNEE = /^(user|team):\d{1,20}$/;
// Archive duration is in minutes; the upper bound is a year, covering Sentry's presets with headroom.
const MAX_IGNORE_MINUTES = 525_600;

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

// invalid_params is both an Orca host code (reaches the panel as is) and a stable code for translation (ADR 0007).
function invalid(message) {
  const e = new SentryError(message, { errorCode: 'invalid_params' });
  e.code = 'invalid_params';
  return e;
}

function checkIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw invalid('ids must be a non-empty array of issue ids');
  }
  const out = [...new Set(ids.map(str))];
  if (out.length > MAX_UPDATE_IDS) {
    throw invalid(`Too many ids: ${out.length} > ${MAX_UPDATE_IDS}`);
  }
  for (const id of out) {
    if (!GROUP_ID.test(id)) {
      throw invalid(`Invalid issue id: ${id.slice(0, 40)}`);
    }
  }
  return out;
}

const isBool = (v) => typeof v === 'boolean';

/** patch → PUT body from contract fields only; anything else (merge, discard, priority…) is an error, not a silent skip. */
export function checkPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw invalid('patch must be an object');
  }
  const body = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) {
      continue;
    }
    if (k === 'status' && STATUSES.includes(v)) {
      body.status = v;
    } else if (k === 'substatus' && SUBSTATUSES.includes(v)) {
      body.substatus = v;
    } else if (k === 'statusDetails' && v && typeof v === 'object' && !Array.isArray(v)) {
      body.statusDetails = checkStatusDetails(v);
    } else if (k === 'assignedTo' && typeof v === 'string' && (v === '' || ASSIGNEE.test(v))) {
      body.assignedTo = v;
    } else if ((k === 'isBookmarked' || k === 'hasSeen') && isBool(v)) {
      body[k] = v;
    } else {
      throw invalid(`Unsupported patch field: ${str(k).slice(0, 40)}`);
    }
  }
  if (Object.keys(body).length === 0) {
    throw invalid('patch is empty');
  }
  // Sentry would silently interpret inconsistent combinations its own way, so reject them: substatus and
  // ignoreDuration only for archive (and not together), inNextRelease only for resolved.
  const details = body.statusDetails || {};
  if ((body.substatus || body.statusDetails) && !body.status) {
    throw invalid('substatus and statusDetails need status');
  }
  if (body.substatus && body.status !== 'ignored') {
    throw invalid('substatus needs status: ignored');
  }
  if (details.inNextRelease && body.status !== 'resolved') {
    throw invalid('inNextRelease needs status: resolved');
  }
  if (details.ignoreDuration && (body.status !== 'ignored' || body.substatus)) {
    throw invalid('ignoreDuration needs status: ignored without substatus');
  }
  return body;
}

function checkStatusDetails(v) {
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === 'inNextRelease' && x === true) {
      out.inNextRelease = true;
    } else if (k === 'ignoreDuration' && Number.isInteger(x) && x > 0 && x <= MAX_IGNORE_MINUTES) {
      out.ignoreDuration = x;
    } else {
      throw invalid(`Unsupported statusDetails field: ${str(k).slice(0, 40)}`);
    }
  }
  return out;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

// "requires a user": an integration/org token on users/me is not an error, just "me" being unavailable (pitfalls, Sentry API).
const needsUser = (e) =>
  e?.status === 403 &&
  (e.detail?.code === 'user-required' || /requires a user/i.test(str(e.detail?.message ?? e.detail)));

export function createActions(orca, connections, { now = Date.now } = {}) {
  const cache = new Map(); // `${kind}|${conn.id}|${url}|${org}` -> { at, data }

  // The key includes url/org: editing a connection with the same id must not serve the old org's lookup.
  async function cached(kind, conn, load) {
    const key = `${kind}|${conn.id}|${conn.url}|${conn.org}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ACTIONS_LOOKUP_TTL_MS) {
      return hit.data;
    }
    const data = await load();
    cache.set(key, { at: now(), data });
    return data;
  }

  async function pages(conn, rest, map) {
    const out = [];
    let cursor;
    for (let page = 0; page < MAX_LOOKUP_PAGES; page++) {
      const res = await request(conn, orgPath(conn.org, rest), { query: { per_page: 100, cursor } });
      for (const item of Array.isArray(res.data) ? res.data : []) {
        const v = map(item);
        if (v) {
          out.push(v);
        }
      }
      if (!res.next?.results) {
        break;
      }
      cursor = res.next.cursor;
    }
    return out;
  }

  // connectionId: a panel on another connection must not re-read foreign ids (sidebar and tab may look at different ones).
  function post(ids, connectionId) {
    try {
      orca.panels.post(EVENTS.issuesChanged, { ids, connectionId });
    } catch (e) {
      orca.log(`panels.post ${EVENTS.issuesChanged}: ${e?.message || e}`);
    }
  }

  async function update(input = {}) {
    // Validate input before resolveConnection and the network: empty ids must never reach a filter-wide PUT.
    const ids = checkIds(input.ids);
    const body = checkPatch(input.patch);
    const conn = await connections.resolveConnection(input);
    // Without `id` in the query Sentry would apply the update to all issues matching the filter (pitfalls); ids are checked above.
    await request(conn, orgPath(conn.org, 'issues/'), { method: 'PUT', query: { id: ids }, body });
    post(ids, conn.id);
    // PUT answers with changed fields only, so we re-read the issues.get contract card. A re-read failure
    // does not undo a successful update: that issue is just absent from updated and the panel keeps its optimistic state.
    const updated = await mapLimit(ids, READBACK_CONCURRENCY, async (id) => {
      try {
        const res = await request(conn, orgPath(conn.org, `issues/${id}/`));
        return toIssueDetails(res.data, conn);
      } catch (e) {
        orca.log(`issues.update: readback ${id}: ${e?.message || e}`);
        return null;
      }
    });
    return { updated: updated.filter(Boolean) };
  }

  async function members(input = {}) {
    const conn = await connections.resolveConnection(input);
    // Invitees without an account (user: null) cannot be assigned, so they are left out of the list.
    return cached('members', conn, () =>
      pages(conn, 'members/', (m) =>
        m?.user?.id == null
          ? null
          : {
              userId: str(m.user.id),
              name: str(m.user.name || m.name || m.user.username || m.email),
              email: str(m.email || m.user.email),
            },
      ),
    );
  }

  async function teams(input = {}) {
    const conn = await connections.resolveConnection(input);
    return cached('teams', conn, () =>
      pages(conn, 'teams/', (t) =>
        t?.id == null ? null : { id: str(t.id), slug: str(t.slug), name: str(t.name || t.slug) },
      ),
    );
  }

  // users/me is not an org path: Sentry's "me" lives outside the organization; the path is fixed by ticket ORC-7 (research/sentry-api-mvp §5).
  async function me(input = {}) {
    const conn = await connections.resolveConnection(input);
    return cached('me', conn, async () => {
      try {
        const res = await request(conn, 'users/me/');
        const u = res.data;
        return u?.id == null ? null : { id: str(u.id), name: str(u.name || u.username || u.email) };
      } catch (e) {
        if (needsUser(e)) {
          return null;
        }
        throw e;
      }
    });
  }

  return { update, members, teams, me };
}

/** Registers issues.update, members.list, teams.list, users.me on top of the connections API (registerConnections). */
export function registerActions(orca, handle, connections, options) {
  const a = createActions(orca, connections, options);
  handle(REQUESTS.issuesUpdate, (input) => a.update(input ?? {}));
  handle(REQUESTS.membersList, (input) => a.members(input ?? {}));
  handle(REQUESTS.teamsList, (input) => a.teams(input ?? {}));
  handle(REQUESTS.usersMe, (input) => a.me(input ?? {}));
  return a;
}
