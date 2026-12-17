// Адаптеры Redux DevTools (ADR 0014 п. 10). Без расширения (ext не задан) — no-op без ошибок: во фрейме Orca его
// обычно нет, а в прод-сборке адаптеры остаются.

const NOOP = () => {};
const extension = () => globalThis.__REDUX_DEVTOOLS_EXTENSION__;
const JUMPS = ['JUMP_TO_STATE', 'JUMP_TO_ACTION'];

/**
 * init(store.get()); на каждый set — send({ type: имя действия }, state), кроме '@@devtools/*'; прыжок по истории —
 * полная замена состояния (replace) без повторного send. Поэтому состояние обязано быть сериализуемым.
 * @returns {() => void} отписка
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
        // Битое состояние от расширения — не повод ронять панель.
      }
    }
  });
  return () => {
    offStore();
    offConn?.();
  };
}

/**
 * Кеш query-core — только метаданные { [queryHash]: { status, fetchStatus, updatedAt, error: message } }: данные
 * (событие — до 900 KiB) в DevTools не уходят; мутации — только имя и статус, без variables. Только чтение.
 * @returns {() => void} отписка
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
