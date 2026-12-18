// query-core keys and timeouts for card and list requests (ADR 0014 item 5): key = [handler name, input], exactly what goes
// into request. Builders omit empty fields: Orca rejects undefined in the input, and null in a key is an extra variant of the same query.
import { REQ } from './transport.js';

// The event arrives trimmed by the worker (worker/trim-event.mjs), up to 900 KiB; parsing may take a while.
const CARD_TIMEOUT_MS = 40000;
// PUT + re-reading issues: two Sentry requests at 15 s each.
const UPDATE_TIMEOUT_MS = 40000;
// Chart and tags are secondary blocks: they run in parallel with the card and do not block it.
const STATS_TIMEOUT_MS = 20000;
const TAGS_TIMEOUT_MS = 20000;
// The list request has a 30 s worker timeout (LIST_REQUEST_TIMEOUT_MS); keep ≥ 5 s above it. Lookups use the 15 s default.
export const LIST_TIMEOUT_MS = 35000;
// Fix in worktree: the host creates the worktree, may run its setup and starts the agent before answering.
const FIX_START_TIMEOUT_MS = 120000;
// Resolve after a merge: re-read, release lookup, PUT, re-read, comment — each up to 15 s, with retries on 429/5xx.
const MERGE_RESOLVE_TIMEOUT_MS = 120000;
// Connection test: two Sentry requests at 15 s each.
const TEST_TIMEOUT_MS = 40000;
// New-issues check: the poll request is 30 s in the worker (LIST_REQUEST_TIMEOUT_MS) plus the regressions request at 15 s.
const CHECK_TIMEOUT_MS = 50000;

const withoutEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));

// build substitutes REQ in transport.js; the lookup is lazy, so the module does not depend on load order.
const TIMEOUTS = [
  ['issuesGet', CARD_TIMEOUT_MS],
  ['issuesEvent', CARD_TIMEOUT_MS],
  ['issuesUpdate', UPDATE_TIMEOUT_MS],
  ['issuesStats', STATS_TIMEOUT_MS],
  ['issuesTags', TAGS_TIMEOUT_MS],
  ['issuesList', LIST_TIMEOUT_MS],
  ['connectionsTest', TEST_TIMEOUT_MS],
  ['notifyCheck', CHECK_TIMEOUT_MS],
  ['fixStart', FIX_START_TIMEOUT_MS],
  ['mergeResolve', MERGE_RESOLVE_TIMEOUT_MS],
];

/**
 * connections.list is one request per page (ADR 0014 item 5): it stays fresh until invalidated (the connections.changed
 * event, connection mutations); gcTime is infinite because currentConn reads the cache even without observers.
 */
export const CONNECTIONS_OPTS = Object.freeze({ staleTime: Infinity, gcTime: Infinity });

export const PING_OPTS = CONNECTIONS_OPTS;

/** Agent MCP setup status: a static check in the worker, so a short stale time is enough (ORC-52). */
export const MCP_OPTS = Object.freeze({ staleTime: 30000, gcTime: 60000 });

/** Request timeout by handler name (createQueryKit.timeoutOf); not in the list: the transport default. */
export const timeoutOf = (name) => TIMEOUTS.find(([key]) => REQ[key] === name)?.[1];

export const keys = {
  connections: () => [REQ.connectionsList, {}],
  ping: () => [REQ.ping, {}],
  issue: (connectionId, id) => [REQ.issuesGet, { connectionId, id }],
  /** Issue events; no eventId in the route -> 'latest'. */
  event: (connectionId, id, eventId) => [REQ.issuesEvent, { connectionId, id, eventId: eventId || 'latest' }],
  /** Prefix of all issue events: refetch/invalidate by it picks whatever is open right now. */
  eventsOf: (connectionId, id) => [REQ.issuesEvent, { connectionId, id }],
  /** Chart series; without period and category: the prefix of all issue charts. */
  stats: (connectionId, issueId, statsPeriod, issueCategory) => [
    REQ.issuesStats,
    withoutEmpty({ connectionId, issueId, statsPeriod, issueCategory }),
  ],
  tags: (connectionId, issueId) => [REQ.issuesTags, { connectionId, issueId }],
  /**
   * List under filters; no cursor in the key: pages go through pageParam. Empty query means "no search", not "default".
   * ids — the "Linked" view (ORC-48): only these issues, whatever their status, so the search text is not sent.
   */
  issues: (connectionId, f, ids) => [
    REQ.issuesList,
    {
      connectionId,
      query: ids ? '' : f.query,
      project: f.project ? [f.project] : [],
      environment: f.environment ? [f.environment] : [],
      statsPeriod: f.statsPeriod,
      sort: f.sort,
      ...(ids ? { ids } : {}),
    },
  ],
  /** Prefix of all connection lists: refetch picks the open one, invalidate also marks the rest stale. */
  issuesOf: (connectionId) => [REQ.issuesList, { connectionId }],
  projects: (connectionId) => [REQ.projectsList, { connectionId }],
  environments: (connectionId) => [REQ.environmentsList, { connectionId }],
  /** Local "Skip for 24 h" records of the connection: { items: [{ id, until }] } (ORC-53). */
  skips: (connectionId) => [REQ.skipsList, { connectionId }],
  /** Local issue ↔ workspace links of the connection: { items: [{ issueId, shortId, workspaceId, createdAt }], current } (ORC-48). */
  links: (connectionId) => [REQ.linksList, { connectionId }],
  /** Whether "Fix in worktree" may run: { available, reason } — the worker's check of the host method and the two permissions (ORC-49). */
  fixCheck: () => [REQ.fixCheck, {}],
  /** Open "branch merged" proposals of the connection: { items: [{ issueId, shortId, workspaceId, branch, target, commit, createdAt }] } (ORC-50). */
  merge: (connectionId) => [REQ.mergePending, { connectionId }],
  /** Asks the worker to run its merge check now (it answers at once). */
  mergeCheck: () => [REQ.mergeCheck, {}],
  /** The per-repository switch of the focused workspace: { available, reason, enabled, repo } (ORC-50). */
  autoclose: () => [REQ.autocloseGet, {}],
  /** Whether agents can use the plugin's MCP server: { state: 'ok' | 'off' | 'problem', reason, params, dev } (ORC-52). */
  mcp: () => [REQ.mcpStatus, {}],
};

export const DEFAULT_FILTERS = Object.freeze({
  query: 'is:unresolved',
  project: '',
  environment: '',
  statsPeriod: '24h',
  sort: 'date',
});

/** Initial state of store `list`; connectionId is the connection it was built for (a different one resets it). */
export const listState = () => ({
  connectionId: null,
  filters: { ...DEFAULT_FILTERS },
  selectedId: null,
  scroll: 0,
  showSkipped: false,
  linkedOnly: false,
});

/** Initial state of store `card`: collapsed sections and the connection the card was opened with (the route has none). */
export const cardState = () => ({ closed: [], connectionId: null });

/** Initial state of store `notify` (new-issues polling, ORC-8): check time and the "N new" counter. */
export const notifyState = () => ({ checkedAt: 0, unseen: 0 });

/** List getNextPageParam: the next page cursor; none (null/undefined) means no more pages. */
export const listCursor = (page) => page?.next?.cursor;

/** Rows of all loaded pages; an id that landed on two pages (the list shifted) appears once. */
export function listItems(data) {
  const seen = new Set();
  const out = [];
  for (const page of data?.pages ?? []) {
    for (const it of page?.items ?? []) {
      if (!seen.has(it.id)) {
        seen.add(it.id);
        out.push(it);
      }
    }
  }
  return out;
}

/** List rows split by the local skips: { shown, skipped }; a record past its `until` no longer hides anything. */
export function splitSkipped(rows, skips, now = Date.now()) {
  const active = new Set((skips?.items ?? []).filter((s) => s.until > now).map((s) => String(s.id)));
  return {
    shown: rows.filter((r) => !active.has(r.id)),
    skipped: rows.filter((r) => active.has(r.id)),
  };
}

/**
 * links.list data → { any, here }: ids of issues linked to any workspace, and to the current one (`current` from the worker;
 * null when it could not be resolved — then nothing is "here"). ids are sorted, so equal sets give equal arrays.
 */
export function linkSets(data) {
  const items = Array.isArray(data?.items) ? data.items : [];
  const ids = (list) => [...new Set(list.map((r) => String(r.issueId)))].sort();
  return {
    any: ids(items),
    here: ids(data?.current ? items.filter((r) => r.workspaceId === data.current) : []),
  };
}

/** Infinite-list data with fn applied to the rows; if fn returns the same row it stays (identity for diff). */
export function mapListRows(data, fn) {
  if (!Array.isArray(data?.pages)) {
    return data;
  }
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: (page?.items ?? []).map(fn),
    })),
  };
}

/** Keys refreshed by the header button on the card (ui.refreshKeys): issue, event, chart, tags. */
export const cardRefreshKeys = (connectionId, issueId) => [
  keys.issue(connectionId, issueId),
  keys.eventsOf(connectionId, issueId),
  keys.stats(connectionId, issueId),
  keys.tags(connectionId, issueId),
];
