// Panel connection (ADR 0014 items 4, 13.4): store `conn` holds only the pin: { pinConn, pinnedId }; the connection
// list is the keys.connections() query in the query-core cache. The tab (ORC-6) keeps its own connection, from the
// marker or chosen in it; the sidebar follows the active one.
import { keys } from './queries.js';

/** Initial state of store `conn`. */
export const connState = () => ({ pinConn: false, pinnedId: null });

/** Screen connection from connections.list data: the pinned one (tab) if it still exists, otherwise the active one. Pure function. */
export function pickConn(data, { pinConn, pinnedId }) {
  const pinned = pinConn && data.connections.find((c) => c.id === pinnedId);
  return pinned || data.connections.find((c) => c.id === data.activeId) || null;
}

/** Connection choice by a screen: in the tab the chosen one is remembered as pinned (pinned one gone -> follow the active one). */
export function settleConn(ctx, data) {
  const store = ctx.stores.conn;
  const conn = pickConn(data, store.get());
  if (store.get().pinConn) {
    store.set({ pinnedId: conn?.id ?? null }, 'conn/settle');
  }
  return conn;
}

/** Current panel connection from the connections.list cache; null: no list in the cache or no connections. */
export function currentConn(ctx) {
  const data = ctx.query.get(keys.connections());
  return data ? pickConn(data, ctx.stores.conn.get()) : null;
}

/** Pin a connection (user choice; the sidebar does not read pinnedId). */
export const pinTo = (ctx, id) => ctx.stores.conn.set({ pinnedId: id }, 'conn/pin');
