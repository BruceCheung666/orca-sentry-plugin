import { SentryError } from './errors.mjs';

// Orca отклоняет ответ хендлера > 1 MiB (UTF-8) и ломает страницу; запас — под обёртку { __parts, part }.
export const MAX_ANSWER = 960 * 1024;
export const MAX_TOTAL = 48 * 1024 * 1024;
export const PART_TTL_MS = 120_000;

/**
 * Хранилище частей больших ответов. Истёкшие части чистятся лениво при обращении —
 * без таймеров, чтобы deactivate() нечего было останавливать.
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
    // Часть уходит строкой внутри JSON: экранирование и многобайтные символы раздувают её — меряем закодированной.
    for (let i = 0, n = Math.min(text.length, 300_000); i < text.length; ) {
      let piece = text.slice(i, i + n);
      if (Buffer.byteLength(JSON.stringify(piece)) > maxAnswer - 1024 && n > 1024) {
        n >>= 1;
        continue;
      }
      // Не разрывать суррогатную пару между частями.
      if (piece.length > 1 && /[\uD800-\uDBFF]$/.test(piece)) {
        piece = piece.slice(0, -1);
      }
      chunks.push(piece);
      i += piece.length;
    }
    return chunks;
  };

  return {
    /** Ответ хендлера → plain JSON (undefined → null) или первая часть { __parts: { id, count }, part }. */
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

    /** Хендлер answer.part: { id, index } → { part }; после последней части ответ удаляется. */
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

/** Обёртка над orca.panels.handle: каждый ответ проходит через answers.pack. */
export function wrapHandle(panels, answers) {
  return (name, fn) => panels.handle(name, async (input, context) => answers.pack(await fn(input, context)));
}
