// Чистая логика опроса новых issues (ORC-8): без таймеров, сети и orca — тестируется напрямую.
export const POLL_MS = 180_000;
export const FIRST_DELAY_MS = 15_000;
export const FORGET_AFTER_MS = 86_400_000;
export const MAX_NOTIFY = 5;

/**
 * known: `{ [issueId]: lastSeenAtMs }` или null (первый цикл); items: [{ id, … }] — ответ списка.
 * → { fresh, known }. Первый цикл только заполняет known: иначе при установке прилетит весь список.
 * Невидимые в ответе записи живут FORGET_AFTER_MS: пустой/усечённый ответ не «воскрешает» issues как новые.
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
