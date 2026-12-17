// Какой экран открыт — в router (core/router.js). backScroll: позиция списка при уходе в карточку; viewIssues
// восстанавливает её один раз.
// pinConn/pinnedId: таб (ORC-6) держит своё подключение — из маркера или выбранное в нём, сайдбар следует активному.
export const state = { version: null, conn: null, selectedId: null, backScroll: null, pinConn: false, pinnedId: null };

/** Подключение экрана из connections.list: закреплённое (таб), если оно ещё есть, иначе активное. */
export function pickConn(data) {
  const pinned = state.pinConn && data.connections.find((c) => c.id === state.pinnedId);
  const conn = pinned || data.connections.find((c) => c.id === data.activeId) || null;
  if (state.pinConn) {
    state.pinnedId = conn?.id ?? null;
  }
  return conn;
}

const DEFAULT_FILTERS = Object.freeze({
  query: 'is:unresolved',
  project: '',
  environment: '',
  statsPeriod: '24h',
  sort: 'date',
});

// Опрос новых issues (ORC-8): время проверки и счётчик приходят событием воркера и ответом notify.check.
export const notif = { checking: false, checkedAt: 0, unseen: 0 };

// gen растёт при каждой перезагрузке списка: «Ещё» от старого курсора не доклеивается к новому списку.
export const iss = {
  connId: null,
  filters: { ...DEFAULT_FILTERS },
  items: [],
  next: null,
  loaded: false,
  error: null,
  loading: false,
  loadingMore: false,
  loadedAt: 0,
  gen: 0,
  lookups: { projects: [], environments: [] },
};

export function resetIssues(connId) {
  Object.assign(iss, {
    connId,
    filters: { ...DEFAULT_FILTERS },
    items: [],
    next: null,
    loaded: false,
    error: null,
    loadingMore: false,
    loadedAt: 0,
    gen: iss.gen + 1,
    lookups: { projects: [], environments: [] },
  });
  state.selectedId = null;
  Object.assign(notif, { checkedAt: 0, unseen: 0 });
}

// issueSeq/eventSeq: ответ на устаревший запрос (другая issue, другое событие) не ложится поверх нового.
export const card = {
  connId: null,
  issueId: null,
  issue: null,
  issueError: null,
  issueLoading: false,
  event: null,
  eventError: null,
  eventLoading: false,
  issueSeq: 0,
  eventSeq: 0,
  closed: new Set(), // свёрнутые секции — переживают переход между событиями и issues
  listScroll: 0,
};
