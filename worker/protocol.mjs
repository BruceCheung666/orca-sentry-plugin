// Panel ↔ worker handler names, a single source of truth: tools/build.mjs inlines REQUESTS into panel/app.js.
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
  skipsList: 'skips.list',
  skipsAdd: 'skips.add',
  skipsRemove: 'skips.remove',
  tabOpen: 'tab.open',
  frameOpen: 'frame.open',
  reposResolve: 'repos.resolve',
});

// Worker → panel events (panels.post). The build does not inline them: the panel keeps the names at the subscription.
export const EVENTS = Object.freeze({
  connectionsChanged: 'connections.changed',
  issuesChanged: 'issues.changed',
  // tab.open → to an already open tab: show { workspaceId, connectionId, issueId } (the marker may be unchanged — ADR 0012).
  tabShow: 'tab.show',
});

// Stable worker error codes (SentryError.errorCode): the panel translates them as `error.<code>` (ADR 0007).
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
  'truncated',
]);
