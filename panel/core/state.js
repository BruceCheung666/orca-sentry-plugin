// Какой экран открыт — в router (core/router.js). Список (фильтры, выбор, прокрутка) — store `list` (ctx.stores.list).
// pinConn/pinnedId: таб (ORC-6) держит своё подключение — из маркера или выбранное в нём, сайдбар следует активному.
export const state = { version: null, conn: null, pinConn: false, pinnedId: null };

/** Подключение экрана из connections.list: закреплённое (таб), если оно ещё есть, иначе активное. */
export function pickConn(data) {
  const pinned = state.pinConn && data.connections.find((c) => c.id === state.pinnedId);
  const conn = pinned || data.connections.find((c) => c.id === data.activeId) || null;
  if (state.pinConn) {
    state.pinnedId = conn?.id ?? null;
  }
  return conn;
}

// Опрос новых issues (ORC-8): время проверки и счётчик приходят событием воркера и ответом notify.check.
export const notif = { checking: false, checkedAt: 0, unseen: 0 };

// Мост до ORC-30: подключение, с которым открыта карточка (в маршруте его нет). Данные карточки — в кеше query-core,
// свёрнутые секции — в store card.
export const card = { connId: null };
