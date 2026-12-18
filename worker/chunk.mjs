import { SentryError } from './errors.mjs';

// Orca rejects a handler response > 1 MiB (UTF-8) and breaks the page; the margin is for the { __parts, part } wrapper.
export const MAX_ANSWER = 960 * 1024;
export const MAX_TOTAL = 48 * 1024 * 1024;
export const PART_TTL_MS = 120_000;

/**
 * Store of parts of large responses. Expired parts are purged lazily on access,
 * with no timers, so deactivate() has nothing to stop.
 */
export function createAnswers({
  now = Date.now,
  maxAnswer = MAX_ANSWER,
  maxTotal = MAX_TOTAL,
  ttlMs = PART_TTL_MS,
} = {}) {
  const parts = new Map(); // id -> { chunks, at }
  let seq = 0;

  const prune = (t) => {
    for (const [id, p] of parts) {
      if (t - p.at > ttlMs) {
        parts.delete(id);
      }
    }
  };

  const split = (text) => {
    const chunks = [];
    // A part travels as a string inside JSON: escaping and multibyte characters inflate it, so measure the encoded form.
    for (let i = 0, n = Math.min(text.length, 300_000); i < text.length; ) {
      let piece = text.slice(i, i + n);
      if (Buffer.byteLength(JSON.stringify(piece)) > maxAnswer - 1024 && n > 1024) {
        n >>= 1;
        continue;
      }
      // Do not split a surrogate pair between parts.
      if (piece.length > 1 && /[\uD800-\uDBFF]$/.test(piece)) {
        piece = piece.slice(0, -1);
      }
      chunks.push(piece);
      i += piece.length;
    }
    return chunks;
  };

  return {
    /** Handler response → plain JSON (undefined → null) or the first part { __parts: { id, count }, part }. */
    pack(result) {
      if (result === undefined) {
        return null;
      }
      const text = JSON.stringify(result);
      const bytes = Buffer.byteLength(text);
      if (bytes <= maxAnswer) {
        return JSON.parse(text);
      }
      if (bytes > maxTotal) {
        throw new SentryError(`The response is too large (${(bytes / 1048576).toFixed(1)} MB)`, {
          errorCode: 'answer_too_large',
        });
      }
      const t = now();
      prune(t);
      const chunks = split(text);
      const id = `${t.toString(36)}.${++seq}`;
      parts.set(id, { chunks, at: t });
      return { __parts: { id, count: chunks.length }, part: chunks[0] };
    },

    /** answer.part handler: { id, index } → { part }; the answer is deleted after the last part. */
    part({ id, index } = {}) {
      const t = now();
      prune(t);
      const p = parts.get(id);
      if (!p || !Number.isInteger(index) || index < 1 || index >= p.chunks.length) {
        throw new SentryError('The response is no longer available — refresh', { errorCode: 'answer_expired' });
      }
      p.at = t;
      const part = p.chunks[index];
      if (index === p.chunks.length - 1) {
        parts.delete(id);
      }
      return { part };
    },

    get pending() {
      return parts.size;
    },
  };
}

/** Wrapper over orca.panels.handle: every response goes through answers.pack. */
export function wrapHandle(panels, answers) {
  return (name, fn) => panels.handle(name, async (input, context) => answers.pack(await fn(input, context)));
}
