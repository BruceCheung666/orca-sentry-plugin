// State and query logger (ADR 0014 item 10): writes nothing until enabled; enabling without a reload —
// `globalThis.__kitDebug = true` in the frame console (localStorage throws in a srcdoc with an opaque origin).
// Mutations — name and status only: variables/data may carry secrets (guardrail 2).

const clip = (v, max = 160) => {
  let text;
  try {
    text = JSON.stringify(v) ?? String(v);
  } catch {
    text = String(v);
  }
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

const keyName = (key) => (Array.isArray(key) ? String(key[0]) : String(key));

/**
 * @param {{ enabled?: () => boolean, sink?: { log: Function }, prefix?: string }} [o]
 *        enabled is checked on every write; sink — console or a fake in tests
 */
export function createLogger({ enabled = () => !!globalThis.__kitDebug, sink = console, prefix = 'kit' } = {}) {
  const debug = (...args) => {
    if (enabled()) {
      sink.log(`[${prefix}]`, ...args);
    }
  };

  return {
    debug,

    /** '[kit] list ← list/filters { changed: [...] }' — only the names of changed fields, values are not written. */
    attachStore: (store) =>
      store.subscribe((state, prev, action) => {
        const changed = Object.keys({ ...prev, ...state }).filter((k) => !Object.is(prev[k], state[k]));
        debug(`${store.name} ← ${action}`, { changed });
      }),

    /** '[kit] issues.get {…} fetch' and '… → success 120ms' (no data); '[kit] mutation connections.save → success'. */
    attachQuery(kit) {
      const started = new Map();
      const offQueries = kit.client.getQueryCache().subscribe((e) => {
        if (e.type !== 'updated') {
          return;
        }
        const { query, action } = e;
        const what = `${keyName(query.queryKey)} ${clip(query.queryKey[1])}`;
        if (action.type === 'fetch') {
          started.set(query.queryHash, Date.now());
          debug(what, 'fetch');
        } else if (action.type === 'success' || action.type === 'error') {
          const ms = Date.now() - (started.get(query.queryHash) ?? Date.now());
          started.delete(query.queryHash);
          debug(
            what,
            `→ ${action.type} ${ms}ms`,
            ...(action.type === 'error' ? [clip(query.state.error?.message)] : []),
          );
        }
      });
      const offMutations = kit.client.getMutationCache().subscribe((e) => {
        if (e.type === 'updated' && ['pending', 'success', 'error'].includes(e.action.type)) {
          debug(`mutation ${keyName(e.mutation.options.mutationKey ?? ['?'])} → ${e.action.type}`);
        }
      });
      return () => {
        offQueries();
        offMutations();
      };
    },
  };
}
