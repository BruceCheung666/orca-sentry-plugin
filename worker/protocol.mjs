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
  issuesTags: 'issues.tags',
  issuesStats: 'issues.stats',
  projectsList: 'projects.list',
  environmentsList: 'environments.list',
  notifyCheck: 'notify.check',
  notifyLocale: 'notify.locale',
  issuesUpdate: 'issues.update',
  membersList: 'members.list',
  teamsList: 'teams.list',
  usersMe: 'users.me',
  tabOpen: 'tab.open',
  frameOpen: 'frame.open',
});

// События воркер → панель (panels.post). Build их не инлайнит — панель держит имена у подписки.
export const EVENTS = Object.freeze({
  connectionsChanged: 'connections.changed',
  issuesChanged: 'issues.changed',
  // tab.open → открытому табу: показать { workspaceId, connectionId, issueId } (маркер мог не измениться — ADR 0012).
  tabShow: 'tab.show',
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
  'workspace_not_found',
  'workspace_remote',
  'tab_open_failed',
  'marker_not_file',
  'file_open_failed',
]);
