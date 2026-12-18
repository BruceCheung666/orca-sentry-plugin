// The read-only tools behind the MCP server (ORC-52). Every tool only reads: the Sentry calls below are all GET (the shared
// client's default), and no write module is imported. Everything that comes from Sentry reaches the agent ONLY through
// untrustedBlock (worker/agent-text.mjs); the text around the blocks is fixed plugin text and numbers. Errors are fixed
// strings: a Sentry `detail` is untrusted text and is never forwarded.
import { field, LIMITS, untrustedBlock } from './agent-text.mjs';
import { ArgError, TOOL_NAMES, validateArgs } from './mcp-spec.mjs';
import { issuePermalink } from './permalink.mjs';
import { orgPath, request } from './sentry-api.mjs';

// Soft cap of one tool result (whole blocks are dropped past it); the HTTP layer adds the hard 1 MiB check.
export const MAX_RESULT_CHARS = 60_000;
const MAX_FRAMES = 10;
const MAX_EXCEPTIONS = 3;
const MAX_CRUMBS = 15;
const MAX_TAGS = 30;
const MAX_EVENT_TAGS = 8;
const MAX_NAMES = 25;
const TEXT = 300;

/** A failure whose message is fixed plugin text (safe to show an agent as is). */
export class ToolError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolError';
  }
}

// By the worker's stable error code; the text never carries Sentry's own `detail`.
const FIXED = {
  sentry_unauthorized: 'Sentry rejected the token (401). Edit the connection in the Sentry plugin panel.',
  sentry_forbidden: 'Sentry denied access (403): the token lacks a required scope.',
  sentry_not_found: 'Sentry did not find it (404): check the id, the connection and the organization.',
  sentry_rate_limited: 'Sentry rate limit reached (429): wait a minute and try again.',
  sentry_unavailable: 'Sentry is unavailable (server error). Try again later.',
  network_error: 'Sentry is unreachable from this machine.',
  timeout: 'Sentry did not respond in time.',
  bad_response: 'The server did not answer like the Sentry API.',
  invalid_url: 'The connection has an invalid Sentry URL.',
  invalid_token: 'The connection has no usable token — edit it in the Sentry plugin panel.',
  no_active_connection: 'No active Sentry connection — add one in the Sentry plugin panel.',
  connection_not_found: 'The Sentry connection was not found.',
  secrets_unavailable: 'The OS keyring is unavailable, so the token cannot be read.',
  workspace_not_found: 'The Orca workspace was not found.',
};

/** Any thrown value → the text of an error result. */
export function errorText(e) {
  if (e instanceof ToolError) {
    return e.message;
  }
  if (e instanceof ArgError) {
    return `Invalid arguments: ${e.message}.`;
  }
  if (e?.errorCode && Object.hasOwn(FIXED, e.errorCode)) {
    return FIXED[e.errorCode];
  }
  return Number.isInteger(e?.status) && e.status > 0
    ? `The Sentry request failed (HTTP ${e.status}).`
    : 'The Sentry request failed.';
}

// Tags that carry who the user is (Sentry's own `user`, `user.*`, ip/email/username variants) never go to an agent.
const PERSONAL_TAG =
  /^(?:(?:.*[._:-])?user(?:[._:-].*)?|client[._-]?ip|(?:.*[._:-])?(?:ip|ip[._-]?address|email|username))$/i;

/** The event's tags without the personal ones; a non-array is no tags. */
export const publicTags = (tags) =>
  (Array.isArray(tags) ? tags : []).filter((tg) => tg && typeof tg === 'object' && !PERSONAL_TAG.test(str(tg.key)));

const str = (v) => (v == null ? '' : String(v));
const flag = (v) => (v ? 'yes' : 'no');
const f = (v, max = LIMITS.default) => field(v, max);

/** Whole blocks joined by blank lines; past the cap the rest is dropped as a counted note (never a half block). */
export function assemble(blocks) {
  const kept = [];
  let size = 0;
  for (const b of blocks) {
    // Stop at the first block that does not fit: a later, smaller block must not jump the order.
    if (size + b.length + 2 > MAX_RESULT_CHARS) {
      break;
    }
    kept.push(b);
    size += b.length + 2;
  }
  if (kept.length < blocks.length) {
    kept.push(`(${blocks.length - kept.length} more blocks omitted: output limit)`);
  }
  return kept.join('\n\n');
}

const issueFields = (it, conn) => [
  ['id', f(it.id)],
  ['short_id', f(it.shortId)],
  ['title', f(it.title, LIMITS.title)],
  ['culprit', f(it.culprit, LIMITS.culprit)],
  ['level', f(it.level)],
  ['status', f(it.status)],
  ['substatus', f(it.substatus)],
  ['priority', f(it.priority)],
  ['project', f(it.project?.slug)],
  ['events', it.count],
  ['users', it.userCount],
  ['first_seen', f(it.firstSeen)],
  ['last_seen', f(it.lastSeen)],
  ['assigned_to', f(it.assignedTo ? `${it.assignedTo.type} ${it.assignedTo.name}` : 'nobody')],
  ['url', f(issuePermalink(conn, it.id), LIMITS.url)],
];

const frameLine = (fr) =>
  `${fr.filename || fr.module || fr.absPath || '?'}:${fr.lineNo ?? '?'} in ${fr.function || '?'}${fr.inApp ? ' [app]' : ''}`;

/** Newest-first frames: the app's own first, at most MAX_FRAMES. trimEvent keeps Sentry's display order (python: oldest first). */
function topFrames(frames, platform) {
  const newestFirst = platform === 'python' ? frames.slice().reverse() : frames;
  const own = newestFirst.filter((fr) => fr.inApp);
  return (own.length > 0 ? own : newestFirst).slice(0, MAX_FRAMES);
}

/** trimmed event (worker/trim-event.mjs) → untrusted blocks: summary, exceptions with top frames, breadcrumbs, tags. */
export function eventBlocks(ev) {
  const blocks = [
    untrustedBlock('event', [
      ['event_id', f(ev.eventID)],
      ['date_created', f(ev.dateCreated)],
      ['platform', f(ev.platform)],
      ['message', f(ev.message, LIMITS.message)],
      ['release', f(ev.release?.version)],
      ['os', f(ev.contexts?.os?.name)],
      ['browser', f(ev.contexts?.browser?.name)],
      ['runtime', f(ev.contexts?.runtime?.name)],
      ['request', f(ev.request ? `${str(ev.request.method)} ${str(ev.request.url).split(/[?#]/)[0]}` : '')],
    ]),
  ];
  (ev.exception?.values ?? []).slice(0, MAX_EXCEPTIONS).forEach((v, i) => {
    const frames = topFrames(Array.isArray(v?.frames) ? v.frames : [], ev.platform);
    blocks.push(
      untrustedBlock(`exception_${i + 1}`, [
        ['type', f(v?.type)],
        ['value', f(v?.value, LIMITS.message)],
        [
          'handled',
          f(v?.mechanism?.handled === null || v?.mechanism?.handled === undefined ? '' : flag(v.mechanism.handled)),
        ],
        ...frames.map((fr, n) => [`frame_${n + 1}`, f(frameLine(fr), TEXT)]),
      ]),
    );
  });
  const crumbs = (ev.breadcrumbs ?? []).slice(-MAX_CRUMBS);
  if (crumbs.length > 0) {
    blocks.push(
      untrustedBlock(
        'breadcrumbs',
        crumbs.map((b, i) => [
          `crumb_${i + 1}`,
          f(`${str(b.category)} ${str(b.level)}: ${str(b.message)}`.trim(), TEXT),
        ]),
      ),
    );
  }
  const tags = publicTags(ev.tags)
    .slice(0, MAX_TAGS)
    .map((tg) => [`tag.${str(tg.key)}`, f(tg.value, LIMITS.tagValue)]);
  if (tags.length > 0) {
    blocks.push(untrustedBlock('tags', tags));
  }
  return blocks;
}

/**
 * deps: { orca, connections, issues (createIssues API), links (createLinks API), version, health: () => { server, hook } }.
 * → { dispatch({ tool, args, workspaceId }) → text, names } — throws ToolError/ArgError/SentryError, which errorText()
 * renders. workspaceId is the Orca workspace the agent was launched in (from its MCP key), null when unknown.
 */
export function createTools({ orca, connections, issues, links, version = '', health = () => ({}) }) {
  const namesBlock = (all) =>
    untrustedBlock(
      'connections',
      all.slice(0, MAX_NAMES).map((c) => ['connection', f(`${c.name} (id ${c.id})`, 120)]),
    );

  /** `name` (id or name, optional) → the connection record; no name → the only one, else the active one. */
  async function pick(name) {
    const { connections: all, activeId } = await connections.list();
    if (all.length === 0) {
      throw new ToolError('No Sentry connection is configured — add one in the Sentry plugin panel.');
    }
    if (name) {
      const byId = all.filter((c) => c.id === name);
      const hits = byId.length > 0 ? byId : all.filter((c) => c.name.toLowerCase() === name.toLowerCase());
      if (hits.length === 1) {
        return hits[0];
      }
      const why = hits.length > 1 ? 'Several connections have that name — use the id.' : 'Unknown connection.';
      throw new ToolError(`${why} Available:\n${namesBlock(all)}`);
    }
    const chosen = all.length === 1 ? all[0] : all.find((c) => c.id === activeId);
    if (!chosen) {
      throw new ToolError(
        `Several Sentry connections are configured: pass \`connection\` (id or name). Available:\n${namesBlock(all)}`,
      );
    }
    return chosen;
  }

  async function status() {
    const { connections: all, activeId } = await connections.list();
    const h = health();
    const blocks = [
      untrustedBlock('worker', [
        ['worker', 'running'],
        ['plugin_version', f(version)],
        ['mcp_server', f(h.server?.listening ? 'listening' : 'not listening')],
        ['launch_hook', f(h.hook ? 'registered' : 'missing')],
        ['connections', all.length],
      ]),
      ...all.slice(0, MAX_NAMES).map((c, i) =>
        untrustedBlock(`connection_${i + 1}`, [
          ['name', f(c.name, 80)],
          ['id', f(c.id, 80)],
          ['host', f(safeHost(c.url), 80)],
          ['organization', f(c.org, 80)],
          ['active', flag(c.id === activeId)],
          ['has_token', flag(c.hasToken)],
          ['token_kind', f(c.tokenKind)],
          ['scopes', f(Array.isArray(c.scopes) ? c.scopes.join(' ') : '', 300)],
        ]),
      ),
    ];
    return assemble(blocks);
  }

  async function getIssue(args) {
    const conn = await pick(args.connection);
    const connectionId = conn.id;
    const [issue, event] = await Promise.all([
      issues.issue({ connectionId, id: args.issue }),
      issues.event({ connectionId, id: args.issue, eventId: 'latest' }).then(
        (ev) => ({ ev }),
        (e) => ({ error: errorText(e) }),
      ),
    ]);
    const blocks = [
      untrustedBlock('issue', [['connection', f(conn.name, 80)], ...issueFields(issue, conn), ...issueExtra(issue)]),
    ];
    if (event.ev) {
      blocks.push(...eventBlocks(event.ev));
    } else {
      blocks.push(`(The latest event could not be read: ${event.error})`);
    }
    return assemble(blocks);
  }

  async function projectIds(connectionId, name) {
    if (/^\d+$/.test(name)) {
      return [name];
    }
    const all = await issues.projects({ connectionId });
    const hit = all.find((p) => p.slug.toLowerCase() === name.toLowerCase());
    if (hit) {
      return [hit.id];
    }
    const slugs = all.slice(0, MAX_NAMES).map((p) => ['project', f(p.slug, 80)]);
    throw new ToolError(`Unknown project. Known projects:\n${untrustedBlock('projects', slugs)}`);
  }

  async function searchIssues(args) {
    const conn = await pick(args.connection);
    const res = await issues.issues({
      connectionId: conn.id,
      query: args.query,
      project: args.project ? await projectIds(conn.id, args.project) : [],
      environment: args.environment ? [args.environment] : [],
      statsPeriod: args.period,
      sort: args.sort,
    });
    const shown = res.items.slice(0, args.limit);
    return assemble([
      untrustedBlock('search', [
        ['connection', f(conn.name, 80)],
        ['query', f(args.query, LIMITS.message)],
        ['returned', shown.length],
        ['more_available', flag(res.items.length > shown.length || res.next)],
      ]),
      ...shown.map((it, i) => untrustedBlock(`issue_${i + 1}`, issueFields(it, conn))),
    ]);
  }

  async function listEvents(args) {
    const conn = await pick(args.connection);
    const full = await connections.resolveConnection({ connectionId: conn.id });
    const res = await request(full, orgPath(full.org, `issues/${encodeURIComponent(args.issue)}/events/`), {
      query: { per_page: args.limit },
    });
    const items = (Array.isArray(res.data) ? res.data : []).slice(0, args.limit);
    return assemble([
      untrustedBlock('events', [
        ['connection', f(conn.name, 80)],
        ['issue', f(args.issue)],
        ['returned', items.length],
      ]),
      ...items.map((ev, i) =>
        untrustedBlock(`event_${i + 1}`, [
          ['event_id', f(ev?.eventID ?? ev?.id)],
          ['date_created', f(ev?.dateCreated)],
          ['platform', f(ev?.platform)],
          ['title', f(ev?.title, LIMITS.title)],
          ['message', f(ev?.message, LIMITS.message)],
          ...publicTags(ev?.tags)
            .slice(0, MAX_EVENT_TAGS)
            .map((tg) => [`tag.${str(tg?.key)}`, f(tg?.value, LIMITS.tagValue)]),
        ]),
      ),
    ]);
  }

  async function linkedIssues(args, workspaceId) {
    if (typeof workspaceId !== 'string' || workspaceId === '') {
      throw new ToolError('This agent was not started in an Orca workspace, so no issues can be linked to it.');
    }
    const conn = await pick(args.connection);
    // Name and branch are only for the reader: a missing entry (closed workspace, old Orca) does not stop the lookup.
    const list = orca.host?.has?.('workspace.list')
      ? await orca.host.call('workspace.list', {}).catch(() => null)
      : null;
    const ws = (Array.isArray(list?.workspaces) ? list.workspaces : []).find((w) => w?.id === workspaceId);
    const { items } = await links.list({ connectionId: conn.id, workspaceId });
    const head = untrustedBlock('workspace', [
      ['connection', f(conn.name, 80)],
      ['workspace', f(ws?.name, 80)],
      ['branch', f(ws?.branch, 80)],
      ['linked', items.length],
    ]);
    if (items.length === 0) {
      return assemble([head, '(No Sentry issues are linked to this workspace.)']);
    }
    // Empty query: linked issues stay visible whatever their status (the same view as the panel's "Linked" filter).
    const found = await issues.issues({ connectionId: conn.id, query: '', ids: items.map((r) => r.issueId) });
    const shown = found.items.slice(0, MAX_RESULTS_LINKED);
    const known = new Set(found.items.map((it) => it.id));
    const missing = items.filter((r) => !known.has(r.issueId));
    const blocks = [head, ...shown.map((it, i) => untrustedBlock(`issue_${i + 1}`, issueFields(it, conn)))];
    if (missing.length > 0) {
      blocks.push(
        untrustedBlock(
          'not_returned',
          missing.slice(0, MAX_NAMES).map((r) => ['short_id', f(r.shortId, 64)]),
        ),
      );
    }
    return assemble(blocks);
  }

  const table = Object.freeze({
    __proto__: null,
    sentry_status: () => status(),
    get_issue: (args) => getIssue(args),
    search_issues: (args) => searchIssues(args),
    list_events: (args) => listEvents(args),
    linked_issues: (args, workspaceId) => linkedIssues(args, workspaceId),
  });

  return {
    names: Object.keys(table),
    /** → the result text. Arguments are validated here, whatever the caller did. */
    async dispatch({ tool, args, workspaceId = null }) {
      if (typeof tool !== 'string' || !TOOL_NAMES.includes(tool) || !(tool in table)) {
        throw new ToolError('Unknown tool.');
      }
      return table[tool](validateArgs(tool, args), workspaceId);
    },
  };
}

const MAX_RESULTS_LINKED = 25;

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

const issueExtra = (issue) => [
  ['category', f(issue.category)],
  ['first_release', f(issue.firstRelease?.version)],
  ['last_release', f(issue.lastRelease?.version)],
];
