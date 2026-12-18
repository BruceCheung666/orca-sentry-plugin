// A store for one UI area in the style of zustand vanilla (ADR 0014 item 4): get / set(patch, name) / subscribe / select.
import { report } from './report.js';

/** true — the value survives JSON.parse(JSON.stringify(v)) losslessly (deep comparison). */
export function isSerializable(value) {
  try {
    const text = JSON.stringify(value);
    return text !== undefined && lossless(value, JSON.parse(text));
  } catch {
    return false;
  }
}

const isPlain = (v) => {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

function lossless(a, b) {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => lossless(v, b[i]));
  }
  if (!isPlain(a)) {
    return false;
  }
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && lossless(a[k], b[k]));
}

/**
 * @param {object} init initial state: JSON values only; actions are plugin functions that take the store
 * @param {{ name: string, strict?: boolean }} opts name — for the logger/DevTools; strict — check isSerializable
 *        on every set and throw (tests and dev, not prod)
 */
export function createStore(init, { name, strict = false }) {
  let state = init;
  const listeners = new Set();
  const check = (value) => {
    if (strict && !isSerializable(value)) {
      throw new TypeError(`store ${name}: state is not serializable (Set/Map/Date/Error/function/undefined/DOM)`);
    }
  };
  check(state);

  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  return {
    name,
    get: () => state,
    set(patch, action = 'set', { replace = false } = {}) {
      const part = typeof patch === 'function' ? patch(state) : patch;
      if (
        replace ? Object.is(part, state) : Object.keys(part).every((k) => k in state && Object.is(state[k], part[k]))
      ) {
        return;
      }
      const next = replace ? part : { ...state, ...part };
      check(next);
      const prev = state;
      state = next;
      // A copy: a listener may unsubscribe a neighbor; already unsubscribed ones are not called. A listener failure does not starve its neighbors.
      for (const listener of [...listeners]) {
        if (listeners.has(listener)) {
          try {
            listener(state, prev, action);
          } catch (e) {
            report(undefined, `store ${name}: listener failed`, e);
          }
        }
      }
    },
    subscribe,
    select(selector, listener, { equals = Object.is, fireImmediately = false } = {}) {
      let current = selector(state);
      if (fireImmediately) {
        listener(current, current);
      }
      return subscribe((s) => {
        const next = selector(s);
        if (!equals(current, next)) {
          const prev = current;
          current = next;
          listener(next, prev);
        }
      });
    },
  };
}
