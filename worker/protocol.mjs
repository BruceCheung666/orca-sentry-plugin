// Имена хендлеров панель ↔ воркер — одно место правды: tools/build.mjs инлайнит REQUESTS в panel/app.js.
export const REQUESTS = Object.freeze({
  ping: 'ping',
  answerPart: 'answer.part',
  connectionsList: 'connections.list',
  connectionsSave: 'connections.save',
  connectionsDelete: 'connections.delete',
  connectionsSetActive: 'connections.setActive',
  connectionsTest: 'connections.test',
  issuesList: 'issues.list',
  issuesGet: 'issues.get',
  issuesEvent: 'issues.event',
  projectsList: 'projects.list',
  environmentsList: 'environments.list',
  notifyCheck: 'notify.check',
  notifyLocale: 'notify.locale',
  issuesUpdate: 'issues.update',
  membersList: 'members.list',
  teamsList: 'teams.list',
  usersMe: 'users.me',
});

// События воркер → панель (panels.post). Build их не инлайнит — панель держит имена у подписки.
export const EVENTS = Object.freeze({
  connectionsChanged: 'connections.changed',
  issuesChanged: 'issues.changed',
});

// Стабильные коды ошибок воркера (SentryError.errorCode): панель переводит их как `error.<code>` (ADR 0007).
export const ERROR_CODES = Object.freeze([
  'connection_not_found',
  'no_active_connection',
  'invalid_url',
  'invalid_org',
  'invalid_token',
  'secrets_unavailable',
  'sentry_unauthorized',
  'sentry_forbidden',
  'sentry_not_found',
  'sentry_rate_limited',
  'sentry_unavailable',
  'network_error',
  'timeout',
  'bad_response',
  'answer_too_large',
  'answer_expired',
  'invalid_params',
]);
