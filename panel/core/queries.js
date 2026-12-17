// Ключи query-core и таймауты запросов карточки (ADR 0014 п. 5): ключ = [имя хендлера, вход] — ровно то, что уйдёт в
// request. Сборщики опускают пустые поля: undefined во входе Orca отклоняет, а null в ключе — лишний вариант того же запроса.
import { REQ } from './transport.js';

// Событие приходит урезанным воркером (worker/trim-event.mjs) — до 900 KiB, разбор может занять время.
const CARD_TIMEOUT_MS = 40000;
// PUT + перечитывание issues — запросы к Sentry по 15 с.
const UPDATE_TIMEOUT_MS = 40000;
// График и теги — вторичные блоки: идут параллельно карточке и не блокируют её.
const STATS_TIMEOUT_MS = 20000;
const TAGS_TIMEOUT_MS = 20000;

const withoutEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));

// REQ подставляет build в transport.js; поиск ленивый — модуль не зависит от порядка загрузки.
const TIMEOUTS = [
  ['issuesGet', CARD_TIMEOUT_MS],
  ['issuesEvent', CARD_TIMEOUT_MS],
  ['issuesUpdate', UPDATE_TIMEOUT_MS],
  ['issuesStats', STATS_TIMEOUT_MS],
  ['issuesTags', TAGS_TIMEOUT_MS],
];

/** Таймаут запроса по имени хендлера (createQueryKit.timeoutOf); нет в списке — умолчание транспорта. */
export const timeoutOf = (name) => TIMEOUTS.find(([key]) => REQ[key] === name)?.[1];

export const keys = {
  connections: () => [REQ.connectionsList, {}],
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
};

/** Ключи, которые обновляет кнопка шапки на карточке (ui.refreshKeys): issue, событие, график, теги. */
export const cardRefreshKeys = (connectionId, issueId) => [
  keys.issue(connectionId, issueId),
  keys.eventsOf(connectionId, issueId),
  keys.stats(connectionId, issueId),
  keys.tags(connectionId, issueId),
];
