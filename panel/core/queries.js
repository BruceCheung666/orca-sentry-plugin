// Ключи query-core и таймауты запросов карточки и списка (ADR 0014 п. 5): ключ = [имя хендлера, вход] — ровно то, что уйдёт в
// request. Сборщики опускают пустые поля: undefined во входе Orca отклоняет, а null в ключе — лишний вариант того же запроса.
import { REQ } from './transport.js';

// Событие приходит урезанным воркером (worker/trim-event.mjs) — до 900 KiB, разбор может занять время.
const CARD_TIMEOUT_MS = 40000;
// PUT + перечитывание issues — запросы к Sentry по 15 с.
const UPDATE_TIMEOUT_MS = 40000;
// График и теги — вторичные блоки: идут параллельно карточке и не блокируют её.
const STATS_TIMEOUT_MS = 20000;
const TAGS_TIMEOUT_MS = 20000;
// Список и справочники (участники, команды, «Мне») ходят в Sentry постранично — таймаут воркера 15 с.
export const LIST_TIMEOUT_MS = 20000;
// Проверка подключения — два запроса к Sentry по 15 с; проверка новых issues — один проход поллера по подключениям.
const TEST_TIMEOUT_MS = 40000;
const CHECK_TIMEOUT_MS = 40000;

const withoutEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));

// REQ подставляет build в transport.js; поиск ленивый — модуль не зависит от порядка загрузки.
const TIMEOUTS = [
  ['issuesGet', CARD_TIMEOUT_MS],
  ['issuesEvent', CARD_TIMEOUT_MS],
  ['issuesUpdate', UPDATE_TIMEOUT_MS],
  ['issuesStats', STATS_TIMEOUT_MS],
  ['issuesTags', TAGS_TIMEOUT_MS],
  ['issuesList', LIST_TIMEOUT_MS],
  ['connectionsTest', TEST_TIMEOUT_MS],
  ['notifyCheck', CHECK_TIMEOUT_MS],
];

/**
 * connections.list — один запрос на страницу (ADR 0014 п. 5): свежим остаётся, пока его не инвалидируют (событие
 * connections.changed, мутации подключений); gcTime бесконечный — currentConn читает кеш и без наблюдателей.
 */
export const CONNECTIONS_OPTS = Object.freeze({ staleTime: Infinity, gcTime: Infinity });

export const PING_OPTS = CONNECTIONS_OPTS;

/** Таймаут запроса по имени хендлера (createQueryKit.timeoutOf); нет в списке — умолчание транспорта. */
export const timeoutOf = (name) => TIMEOUTS.find(([key]) => REQ[key] === name)?.[1];

export const keys = {
  connections: () => [REQ.connectionsList, {}],
  ping: () => [REQ.ping, {}],
  issue: (connectionId, id) => [REQ.issuesGet, { connectionId, id }],
  /** События issue; eventId нет в маршруте → 'latest'. */
  event: (connectionId, id, eventId) => [REQ.issuesEvent, { connectionId, id, eventId: eventId || 'latest' }],
  /** Префикс всех событий issue: refetch/invalidate по нему берёт то, что открыто сейчас. */
  eventsOf: (connectionId, id) => [REQ.issuesEvent, { connectionId, id }],
  /** Ряды графика; без периода и категории — префикс всех графиков issue. */
  stats: (connectionId, issueId, statsPeriod, issueCategory) => [
    REQ.issuesStats,
    withoutEmpty({ connectionId, issueId, statsPeriod, issueCategory }),
  ],
  tags: (connectionId, issueId) => [REQ.issuesTags, { connectionId, issueId }],
  /** Список под фильтрами; курсор в ключе нет — страницы идут pageParam. Пустой query — «без поиска», не «по умолчанию». */
  issues: (connectionId, f) => [
    REQ.issuesList,
    {
      connectionId,
      query: f.query,
      project: f.project ? [f.project] : [],
      environment: f.environment ? [f.environment] : [],
      statsPeriod: f.statsPeriod,
      sort: f.sort,
    },
  ],
  /** Префикс всех списков подключения: refetch берёт открытый, invalidate — ещё и помечает прочие stale. */
  issuesOf: (connectionId) => [REQ.issuesList, { connectionId }],
  projects: (connectionId) => [REQ.projectsList, { connectionId }],
  environments: (connectionId) => [REQ.environmentsList, { connectionId }],
};

export const DEFAULT_FILTERS = Object.freeze({
  query: 'is:unresolved',
  project: '',
  environment: '',
  statsPeriod: '24h',
  sort: 'date',
});

/** Начальное состояние store `list`; connectionId — подключение, для которого оно набрано (другое — сброс). */
export const listState = () => ({ connectionId: null, filters: { ...DEFAULT_FILTERS }, selectedId: null, scroll: 0 });

/** Начальное состояние store `card`: свёрнутые секции и подключение, с которым открыта карточка (в маршруте его нет). */
export const cardState = () => ({ closed: [], connectionId: null });

/** Начальное состояние store `notify` (опрос новых issues, ORC-8): время проверки и счётчик «N new». */
export const notifyState = () => ({ checkedAt: 0, unseen: 0 });

/** getNextPageParam списка: курсор следующей страницы; нет его (null/undefined) — страниц больше нет. */
export const listCursor = (page) => page?.next?.cursor;

/** Строки всех загруженных страниц; id, попавший на две страницы (список сдвинулся), — один раз. */
export function listItems(data) {
  const seen = new Set();
  const out = [];
  for (const page of data?.pages ?? []) {
    for (const it of page?.items ?? []) {
      if (!seen.has(it.id)) {
        seen.add(it.id);
        out.push(it);
      }
    }
  }
  return out;
}

/** Данные infinite-списка с применённым к строкам fn; fn вернул ту же строку — она остаётся (identity для diff). */
export function mapListRows(data, fn) {
  if (!Array.isArray(data?.pages)) {
    return data;
  }
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: (page?.items ?? []).map(fn),
    })),
  };
}

/** Ключи, которые обновляет кнопка шапки на карточке (ui.refreshKeys): issue, событие, график, теги. */
export const cardRefreshKeys = (connectionId, issueId) => [
  keys.issue(connectionId, issueId),
  keys.eventsOf(connectionId, issueId),
  keys.stats(connectionId, issueId),
  keys.tags(connectionId, issueId),
];
