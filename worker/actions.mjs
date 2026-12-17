// Действия над issue (issues.update — единственная точка мутации) и справочники для Assign: участники, команды, «я».
import { SentryError } from './errors.mjs';
import { toIssueDetails } from './issues.mjs';
import { EVENTS, REQUESTS } from './protocol.mjs';
import { orgPath, request } from './sentry-api.mjs';

export const ACTIONS_LOOKUP_TTL_MS = 5 * 60_000;
// UI шлёт одну issue; Sentry принимает до 1000 id, но после PUT каждую перечитываем — держим скромный потолок.
export const MAX_UPDATE_IDS = 25;
const MAX_LOOKUP_PAGES = 10;
const READBACK_CONCURRENCY = 4;
// В PUT `id` уходит query-параметром: только числовой id группы — shortId или мусор Sentry отверг бы 400.
const GROUP_ID = /^\d{1,20}$/;
const STATUSES = ['resolved', 'unresolved', 'ignored'];
const SUBSTATUSES = ['archived_until_escalating', 'archived_forever'];
const ASSIGNEE = /^(user|team):\d{1,20}$/;
// Длительность архива — минуты; верхняя граница — год, как у пресетов Sentry с запасом.
const MAX_IGNORE_MINUTES = 525_600;

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

// invalid_params — и host-код Orca (доходит до панели как есть), и стабильный код для перевода (ADR 0007).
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

/** patch → тело PUT только из полей контракта; всё остальное (merge, discard, priority…) — ошибка, не тихий пропуск. */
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
  // Несогласованные сочетания Sentry молча трактовал бы по-своему — отклоняем: substatus и ignoreDuration — только
  // у архива (и не вместе), inNextRelease — только у resolved.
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

// «requires a user»: integration/org-токен на users/me — не ошибка, а «я» недоступно (pitfalls, Sentry API).
const needsUser = (e) =>
  e?.status === 403 &&
  (e.detail?.code === 'user-required' || /requires a user/i.test(str(e.detail?.message ?? e.detail)));

export function createActions(orca, connections, { now = Date.now } = {}) {
  const cache = new Map(); // `${kind}|${conn.id}|${url}|${org}` -> { at, data }

  // Ключ включает url/org: правка подключения с тем же id не отдаёт справочник старой org.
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

  // connectionId — панель другого подключения не перечитывает чужие id (сайдбар и таб могут смотреть разные).
  function post(ids, connectionId) {
    try {
      orca.panels.post(EVENTS.issuesChanged, { ids, connectionId });
    } catch (e) {
      orca.log(`panels.post ${EVENTS.issuesChanged}: ${e?.message || e}`);
    }
  }

  async function update(input = {}) {
    // Проверка входа — до resolveConnection и сети: пустой ids не должен дойти до PUT по всему фильтру.
    const ids = checkIds(input.ids);
    const body = checkPatch(input.patch);
    const conn = await connections.resolveConnection(input);
    // Без `id` в query Sentry применил бы апдейт ко всем issues по фильтру (pitfalls) — ids проверены выше.
    await request(conn, orgPath(conn.org, 'issues/'), { method: 'PUT', query: { id: ids }, body });
    post(ids, conn.id);
    // PUT отвечает только изменёнными полями — карточку контракта issues.get перечитываем. Сбой перечитывания
    // не отменяет успешный апдейт: такой issue просто нет в updated, панель оставляет оптимистичное состояние.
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
    // Приглашённые без аккаунта (user: null) назначить нельзя — их нет в списке.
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

  // users/me — не org-путь: «я» у Sentry вне организации; путь фиксирован тикетом ORC-7 (research/sentry-api-mvp §5).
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

/** Регистрирует issues.update, members.list, teams.list, users.me поверх API подключений (registerConnections). */
export function registerActions(orca, handle, connections, options) {
  const a = createActions(orca, connections, options);
  handle(REQUESTS.issuesUpdate, (input) => a.update(input ?? {}));
  handle(REQUESTS.membersList, (input) => a.members(input ?? {}));
  handle(REQUESTS.teamsList, (input) => a.teams(input ?? {}));
  handle(REQUESTS.usersMe, (input) => a.me(input ?? {}));
  return a;
}
