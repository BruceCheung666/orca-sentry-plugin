// Local "Skip for 24 h": hides an issue from the user's own list. Nothing is written to Sentry (ORC-53).
import { SentryError } from './errors.mjs';
import { REQUESTS } from './protocol.mjs';

export const SKIP_TTL_MS = 24 * 60 * 60 * 1000;
export const SKIPS_PREFIX = 'skips.v1:';
// A guard against unbounded growth of the record: the oldest skips go first.
const MAX_SKIPS = 1000;
const GROUP_ID = /^\d{1,20}$/;
const MAX_CONNECTION_ID = 100;

function invalid(message) {
  const e = new SentryError(message, { errorCode: 'invalid_params' });
  e.code = 'invalid_params';
  return e;
}

function checkConnectionId(v) {
  if (typeof v !== 'string' || v === '' || v.length > MAX_CONNECTION_ID) {
    throw invalid('connectionId must be a non-empty string');
  }
  return v;
}

export function createSkips(orca, { now = Date.now } = {}) {
  const key = (connectionId) => `${SKIPS_PREFIX}${connectionId}`;

  // From storage we take only { "<numeric id>": <future unix ms> } pairs; expired ones are dropped.
  const live = (value, t) =>
    Object.fromEntries(
      Object.entries(value && typeof value === 'object' && !Array.isArray(value) ? value : {}).filter(
        ([id, until]) => GROUP_ID.test(id) && Number.isFinite(until) && until > t,
      ),
    );
  const items = (record) => Object.entries(record).map(([id, until]) => ({ id, until }));

  // Writes go one at a time: otherwise read-modify-write of storage from parallel requests loses records.
  let queue = Promise.resolve();
  const exclusive = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  /** Active skips of the connection; the cleanup of expired records goes back to storage. */
  const list = (input = {}) =>
    exclusive(async () => {
      const connectionId = checkConnectionId(input.connectionId);
      const stored = await orca.storage.get(key(connectionId));
      const record = live(stored, now());
      if (stored && Object.keys(stored).length !== Object.keys(record).length) {
        await (Object.keys(record).length
          ? orca.storage.set(key(connectionId), record)
          : orca.storage.delete(key(connectionId)));
      }
      return { items: items(record) };
    });

  const checkId = (v) => {
    const id = typeof v === 'string' || typeof v === 'number' ? String(v) : '';
    if (!GROUP_ID.test(id)) {
      throw invalid('id must be a numeric issue id');
    }
    return id;
  };

  /** Un-skip (Undo of Skip, "Unskip" in the menu): drops the record; an absent one is not an error. */
  const remove = (input = {}) =>
    exclusive(async () => {
      const connectionId = checkConnectionId(input.connectionId);
      const id = checkId(input.id);
      const record = live(await orca.storage.get(key(connectionId)), now());
      delete record[id];
      await (Object.keys(record).length
        ? orca.storage.set(key(connectionId), record)
        : orca.storage.delete(key(connectionId)));
      return { items: items(record) };
    });

  const add = (input = {}) =>
    exclusive(async () => {
      const connectionId = checkConnectionId(input.connectionId);
      const id = checkId(input.id);
      const t = now();
      const record = live(await orca.storage.get(key(connectionId)), t);
      delete record[id];
      record[id] = t + SKIP_TTL_MS;
      // Integer-like keys do not keep insertion order, so the oldest are found by `until`.
      const kept = Object.entries(record)
        .sort((a, b) => a[1] - b[1])
        .slice(-MAX_SKIPS);
      await orca.storage.set(key(connectionId), Object.fromEntries(kept));
      return { items: kept.map(([i, until]) => ({ id: i, until })) };
    });

  return { list, add, remove };
}

/** Registers skips.list, skips.add and skips.remove. */
export function registerSkips(orca, handle) {
  const s = createSkips(orca);
  handle(REQUESTS.skipsList, (input) => s.list(input ?? {}));
  handle(REQUESTS.skipsAdd, (input) => s.add(input ?? {}));
  handle(REQUESTS.skipsRemove, (input) => s.remove(input ?? {}));
  return s;
}
