// Хранилище одной области интерфейса в стиле zustand vanilla (ADR 0014 п. 4): get / set(patch, name) / subscribe / select.
import { report } from './report.js';

/** true — значение переживает JSON.parse(JSON.stringify(v)) без потерь (глубокое сравнение). */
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
 * @param {object} init начальное состояние: только JSON-значения; действия — функции плагина, принимающие store
 * @param {{ name: string, strict?: boolean }} opts name — для логгера/DevTools; strict — на каждом set проверять
 *        isSerializable и бросать (тесты и dev, не прод)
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
      // Копия: слушатель может отписать соседа; уже отписанных не зовём. Сбой слушателя соседей не лишает.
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
