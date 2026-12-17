// Подключение панели (ADR 0014 п. 4, 13.4): store `conn` держит только закрепление — { pinConn, pinnedId }; список
// подключений — запрос keys.connections() в кеше query-core. Таб (ORC-6) держит своё подключение — из маркера или выбранное
// в нём, сайдбар следует активному.
import { keys } from './queries.js';

/** Начальное состояние store `conn`. */
export const connState = () => ({ pinConn: false, pinnedId: null });

/** Подключение экрана из данных connections.list: закреплённое (таб), если оно ещё есть, иначе активное. Чистая функция. */
export function pickConn(data, { pinConn, pinnedId }) {
  const pinned = pinConn && data.connections.find((c) => c.id === pinnedId);
  return pinned || data.connections.find((c) => c.id === data.activeId) || null;
}

/** Выбор подключения экраном: в табе выбранное запоминается закреплённым (закреплённое пропало → следуем за активным). */
export function settleConn(ctx, data) {
  const store = ctx.stores.conn;
  const conn = pickConn(data, store.get());
  if (store.get().pinConn) {
    store.set({ pinnedId: conn?.id ?? null }, 'conn/settle');
  }
  return conn;
}

/** Подключение панели сейчас — по кешу connections.list; null — списка в кеше нет или подключений нет. */
export function currentConn(ctx) {
  const data = ctx.query.get(keys.connections());
  return data ? pickConn(data, ctx.stores.conn.get()) : null;
}

/** Закрепить подключение (выбор пользователя; в сайдбаре pinnedId не читается). */
export const pinTo = (ctx, id) => ctx.stores.conn.set({ pinnedId: id }, 'conn/pin');
