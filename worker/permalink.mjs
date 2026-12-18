// Issue page URL built from the connection, never from a Sentry response (shared by "Fix in worktree" and the MCP tools).
import { apiBase } from './sentry-api.mjs';

/** `<url>/organizations/<org>/issues/<id>/` */
export const issuePermalink = (conn, issueId) =>
  `${apiBase(conn.url)}/organizations/${encodeURIComponent(conn.org)}/issues/${encodeURIComponent(issueId)}/`;
