// Local link "Sentry issue ↔ Orca workspace" (ORC-48): a durable record for "Fix in worktree" and "close after merge".
// Nothing is written to Sentry; the record holds ids only — no titles, tokens or paths (guardrails 2 and 5).
import { SentryError } from './errors.mjs';
import { REQUESTS } from './protocol.mjs';
import { resolveWorkspace } from './workspace.mjs';

export const LINKS_PREFIX = 'links.v1:';
// A cap on one connection's record: a full store refuses new links instead of silently dropping old ones.
export const MAX_LINKS = 500;
const ISSUE_ID = /^\d{1,20}$/;
const SHORT_ID = /^[\w.-]{1,64}$/;
// `identity:wt2:local:<uuid>` in Orca; only the alphabet and length are checked, the form is the host's business.
const WORKSPACE_ID = /^[\w.:-]{1,200}$/;
const MAX_CONNECTION_ID = 100;

function invalid(message) {
  const e = new SentryError(message, { errorCode: 'invalid_params' });
  e.code = 'invalid_params';
  return e;
}

const checkConnectionId = (v) => {
  if (typeof v !== 'string' || v === '' || v.length > MAX_CONNECTION_ID) {
    throw invalid('connectionId must be a non-empty string');
  }
  return v;
};
const checkIssueId = (v) => {
  const id = typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  if (!ISSUE_ID.test(id)) {
    throw invalid('issueId must be a numeric issue id');
  }
  return id;
};
const checkShortId = (v) => {
  if (typeof v !== 'string' || !SHORT_ID.test(v)) {
    throw invalid('shortId must be a short issue id like WEB-1A');
  }
  return v;
};
const checkWorkspaceId = (v) => {
  if (typeof v !== 'string' || !WORKSPACE_ID.test(v)) {
    throw invalid('workspaceId is not a valid workspace id');
  }
  return v;
};

// From storage we take only valid records with known fields; one (issue, workspace) pair appears once.
function sanitize(value) {
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(value?.items) ? value.items : []) {
    if (
      !r ||
      !ISSUE_ID.test(String(r.issueId)) ||
      !SHORT_ID.test(String(r.shortId)) ||
      !WORKSPACE_ID.test(String(r.workspaceId)) ||
      !Number.isFinite(r.createdAt)
    ) {
      continue;
    }
    const key = `${r.issueId}|${r.workspaceId}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ issueId: String(r.issueId), shortId: r.shortId, workspaceId: r.workspaceId, createdAt: r.createdAt });
    }
  }
  return out;
}

export function createLinks(orca, { now = Date.now } = {}) {
  const key = (connectionId) => `${LINKS_PREFIX}${connectionId}`;
  const read = async (connectionId) => sanitize(await orca.storage.get(key(connectionId)));
  const write = (connectionId, items) =>
    items.length ? orca.storage.set(key(connectionId), { items }) : orca.storage.delete(key(connectionId));

  // Writes go one at a time: otherwise read-modify-write of storage from parallel requests loses records.
  let queue = Promise.resolve();
  const exclusive = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  /** All links of the connection, optionally of one workspace. */
  const list = async (input = {}) => {
    const connectionId = checkConnectionId(input.connectionId);
    const workspaceId = input.workspaceId == null ? null : checkWorkspaceId(input.workspaceId);
    const items = await read(connectionId);
    return { items: workspaceId ? items.filter((r) => r.workspaceId === workspaceId) : items };
  };

  /** Idempotent: an existing (issue, workspace) pair keeps its record and createdAt. */
  const add = (input = {}) =>
    exclusive(async () => {
      const connectionId = checkConnectionId(input.connectionId);
      const issueId = checkIssueId(input.issueId);
      const shortId = checkShortId(input.shortId);
      const workspaceId = checkWorkspaceId(input.workspaceId);
      const items = await read(connectionId);
      if (items.some((r) => r.issueId === issueId && r.workspaceId === workspaceId)) {
        return { items, added: false };
      }
      if (items.length >= MAX_LINKS) {
        throw new SentryError('Too many issue links — remove some first', { errorCode: 'links_limit' });
      }
      items.push({ issueId, shortId, workspaceId, createdAt: now() });
      await write(connectionId, items);
      return { items, added: true };
    });

  /** An absent link is not an error: `removed` says whether anything was actually unlinked. */
  const remove = (input = {}) =>
    exclusive(async () => {
      const connectionId = checkConnectionId(input.connectionId);
      const issueId = checkIssueId(input.issueId);
      const workspaceId = checkWorkspaceId(input.workspaceId);
      const items = await read(connectionId);
      const kept = items.filter((r) => !(r.issueId === issueId && r.workspaceId === workspaceId));
      const removed = kept.length !== items.length;
      if (removed) {
        await write(connectionId, kept);
      }
      return { items: kept, removed };
    });

  /** Distinct ids of linked issues of the connection (for the poller). */
  const issueIds = async (connectionId) => [...new Set((await read(connectionId)).map((r) => r.issueId))];

  return { list, add, remove, issueIds };
}

/** Focused workspace id, or null when it cannot be resolved (the panel then offers nothing, add reports the reason). */
const currentWorkspaceId = (orca) =>
  resolveWorkspace(orca).then(
    (ws) => ws.id,
    () => null,
  );

/**
 * Registers links.list / links.add / links.remove. add always links the focused workspace (a remote one is refused by
 * resolveWorkspace); remove takes an explicit workspaceId or the focused one. Every answer carries `current`.
 */
export function registerLinks(orca, handle, connections, links = createLinks(orca)) {
  const answer = async (res) => ({ ...res, current: await currentWorkspaceId(orca) });
  const known = async (connectionId) => {
    checkConnectionId(connectionId);
    const { connections: all } = await connections.list();
    if (!all.some((c) => c.id === connectionId)) {
      throw new SentryError('Connection not found — refresh the list', { errorCode: 'connection_not_found' });
    }
  };

  handle(REQUESTS.linksList, async (input) => answer(await links.list(input ?? {})));
  handle(REQUESTS.linksAdd, async (input = {}) => {
    await known(input?.connectionId);
    const ws = await resolveWorkspace(orca);
    return answer(await links.add({ ...input, workspaceId: ws.id }));
  });
  handle(REQUESTS.linksRemove, async (input) => {
    const given = input?.workspaceId;
    const workspaceId = given == null ? (await resolveWorkspace(orca)).id : given;
    return answer(await links.remove({ ...(input ?? {}), workspaceId }));
  });
  return links;
}
