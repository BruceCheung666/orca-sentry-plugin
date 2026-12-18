// Pure polling logic for new issues (ORC-8): no timers, network or orca, so it is tested directly.
export const POLL_MS = 180_000;
export const FIRST_DELAY_MS = 15_000;
export const FORGET_AFTER_MS = 86_400_000;
export const MAX_NOTIFY = 5;

/**
 * known: `{ [issueId]: lastSeenAtMs }` or null (first cycle); items: [{ id, … }] is the list response.
 * → { fresh, known }. The first cycle only fills known: otherwise the whole list would arrive on install.
 * Entries missing from the response live for FORGET_AFTER_MS: an empty/truncated response must not "resurrect" issues as new.
 */
export function diffNew(known, items, now = Date.now()) {
  const seen = (Array.isArray(items) ? items : []).filter((it) => it && typeof it.id === 'string' && it.id);
  const next = {};
  for (const [id, at] of Object.entries(known ?? {})) {
    if (Number.isFinite(at) && now - at < FORGET_AFTER_MS) {
      next[id] = at;
    }
  }
  const fresh = [];
  for (const it of seen) {
    if (known !== null && known !== undefined && !Object.hasOwn(known, it.id)) {
      fresh.push(it);
    }
    next[it.id] = now;
  }
  return { fresh, known: next };
}

/**
 * Regression of linked issues (ORC-48), pure. known: `{ [issueId]: wasRegressed }` — the state seen at the previous cycle,
 * or null; linkedIds: ids with a link; items: [{ id, status, substatus }] — the answer for those ids. → { fresh, current, known }.
 * fresh — a TRANSITION not-regressed → regressed (notify once); an issue seen for the first time (first cycle after start,
 * a just linked one) only gets its baseline recorded, as in diffNew. current — all regressed now (status bar).
 * An id missing from the answer keeps its state (an empty/truncated answer must not fake a transition); unlinked ids are dropped.
 */
export function diffRegressed(known, linkedIds, items) {
  const linked = new Set(linkedIds);
  const seen = (Array.isArray(items) ? items : []).filter((it) => it && linked.has(it.id));
  const isRegressed = (it) => it.status === 'unresolved' && it.substatus === 'regressed';
  const next = {};
  for (const [id, was] of Object.entries(known ?? {})) {
    if (linked.has(id) && typeof was === 'boolean') {
      next[id] = was;
    }
  }
  const fresh = [];
  for (const it of seen) {
    if (next[it.id] === false && isRegressed(it)) {
      fresh.push(it);
    }
    next[it.id] = isRegressed(it);
  }
  return { fresh, current: seen.filter(isRegressed), known: next };
}
