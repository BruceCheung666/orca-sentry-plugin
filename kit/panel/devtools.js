// Redux DevTools adapters (ADR 0014 item 10). Without the extension (ext not set) they are a no-op with no errors: the
// Orca frame usually lacks it, and the adapters stay in the production build.

const NOOP = () => {};
const extension = () => globalThis.__REDUX_DEVTOOLS_EXTENSION__;
const JUMPS = ['JUMP_TO_STATE', 'JUMP_TO_ACTION'];

/**
 * init(store.get()); on every set — send({ type: action name }, state), except '@@devtools/*'; a history jump is
 * a full state replacement (replace) without another send. Hence the state must be serializable.
 * @returns {() => void} unsubscribe
 */
export function connectDevtools(store, { name = store.name, ext = extension() } = {}) {
  if (typeof ext?.connect !== 'function') {
    return NOOP;
  }
  const conn = ext.connect({ name });
  conn.init(store.get());
  const offStore = store.subscribe((state, _prev, action) => {
    if (!action.startsWith('@@devtools/')) {
      conn.send({ type: action }, state);
    }
  });
  const offConn = conn.subscribe?.((msg) => {
    if (msg?.type === 'DISPATCH' && JUMPS.includes(msg.payload?.type) && typeof msg.state === 'string') {
      try {
        store.set(JSON.parse(msg.state), '@@devtools/jump', { replace: true });
      } catch {
        // A broken state from the extension is no reason to crash the panel.
      }
    }
  });
  return () => {
    offStore();
    offConn?.();
  };
}

/**
 * The query-core cache — metadata only { [queryHash]: { status, fetchStatus, updatedAt, error: message } }: data
 * (an event is up to 900 KiB) does not go to DevTools; mutations — name and status only, no variables. Read-only.
 * @returns {() => void} unsubscribe
 */
export function connectQueryDevtools(kit, { name = 'query', ext = extension() } = {}) {
  if (typeof ext?.connect !== 'function') {
    return NOOP;
  }
  const conn = ext.connect({ name });
  const cache = kit.client.getQueryCache();
  const snapshot = () =>
    Object.fromEntries(
      cache.getAll().map((q) => [
        q.queryHash,
        {
          status: q.state.status,
          fetchStatus: q.state.fetchStatus,
          updatedAt: q.state.dataUpdatedAt,
          error: q.state.error ? String(q.state.error.message ?? q.state.error) : null,
        },
      ]),
    );
  conn.init(snapshot());
  const offQueries = cache.subscribe((e) => {
    if (e.type === 'updated') {
      conn.send({ type: `${String(e.query.queryKey[0])} ${e.action.type}` }, snapshot());
    } else if (e.type === 'added' || e.type === 'removed') {
      conn.send({ type: `${String(e.query.queryKey[0])} ${e.type}` }, snapshot());
    }
  });
  const offMutations = kit.client.getMutationCache().subscribe((e) => {
    if (e.type === 'updated' && ['pending', 'success', 'error'].includes(e.action.type)) {
      conn.send(
        { type: `mutation ${String(e.mutation.options.mutationKey?.[0] ?? '?')} → ${e.action.type}` },
        snapshot(),
      );
    }
  });
  return () => {
    offQueries();
    offMutations();
  };
}
