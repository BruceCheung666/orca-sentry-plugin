# Research: the Sentry Web API for the MVP

Date: 2026-12-16. Sources: docs.sentry.io (pagination, list-an-organizations-issues,
retrieve-an-issue-event, update-an-issue, environments, auth-tokens, token-formats,
retrieve-an-organization), the getsentry/sentry master code (`src/sentry/api/serializers/models/
group.py`, `group_stream.py`, `actor.py`, `event.py`, `src/sentry/api/helpers/group_index/
index.py`, `src/sentry/issues/issue_search.py`, `src/sentry/api/exceptions.py`,
`middleware/ratelimit.py`, `api/permissions.py`, `api/urls.py`), develop.sentry.dev/self-hosted.
Question: the details needed for the MVP client — pagination, list item fields, query
syntax, event structure, the current user, environments, errors, tokens, connection check,
self-hosted differences.

## Short answer

The MVP is covered by four calls: `GET /organizations/{org}/issues/` (list + `stats`
by default for 24h, Link pagination), `GET /organizations/{org}/issues/{id}/events/
latest|recommended/` (the card), `PUT /organizations/{org}/issues/?id=…` (actions),
`GET /users/me/` (the current user — user token only). **An Org Auth Token
(`sntrys_`) is not suitable for issues** — its only scope is `org:ci`; a Personal Token
(`sntryu_`) or an Internal Integration token is needed. Self-hosted: the same paths, Seer/autofix
are unavailable, there is no server version in the API.

## 1. Pagination

- The `Link` header, two items separated by a comma: `<url>; rel="previous|next";
  results="true|false"; cursor="<id>:<offset>:<is_prev>"`. Example: `rel="next";
  results="true"; cursor="0:100:0"`.
- The next page exists while `rel="next"` has `results="true"`. Cursors are always returned
  (even for empty pages) — docs: usable for polling new data.
- issues has no `per_page`; the page size is `limit` (max 100). An invalid cursor →
  400 `ParseError("Invalid cursor parameter.")`.

## 2. An issues list item

- Base fields always: `id, shareId, shortId, title, culprit, permalink, logger, level,
  status, statusDetails, substatus, isPublic, platform, priority, priorityLockedAt,
  project{id,name,slug,platform}, type, issueType, issueCategory, metadata, numComments,
  assignedTo, isBookmarked, isSubscribed, subscriptionDetails, hasSeen, annotations` +
  seen-stats `count, userCount, firstSeen, lastSeen` (**`count` is a string**) + `isUnhandled`.
- `assignedTo` (ActorSerializer): user → `{type:"user", id:"<str>", name, email}`; team →
  `{type:"team", id:"<str>", name}`; `null` if unassigned.
- `stats`: `{<period>: [[ts, count], …]}` — the key equals the requested `groupStatsPeriod`;
  without the parameter → `"24h"` (stats come by default). `""` disables; allowed `""`,
  `24h`, `14d`, `auto`; anything else → 400.
- `collapse` (repeatable): `stats` — removes `stats/lifetime/filtered/sessionCount` and
  the snuba queries (cheaper — for notification polling); `base` — only `id` + seen-stats.
- `expand`: `owners`, `integrationIssues`, `sentryAppIssues`, `sessions`,
  `latestEventHasAttachments`. `expand=inbox` is not handled in the master stream serializer
  (mentioned in docs — a discrepancy).
- `hasSeen/isBookmarked/isSubscribed` are computed from `request.user`; for tokens without
  a user (org token, internal integration) — always `false`.
- `priority`: `low|medium|high`. `query` defaults to `is:unresolved`; an empty string = all.
  `environment` — an array of names, `project` — an array of ids or `-1`. Scope `event:read`.
- The project-scoped `/projects/{org}/{proj}/issues/` is deprecated in favor of the org endpoint.

## 3. Query cheat sheet

- `is:` statuses `unresolved | resolved | ignored | archived` (a synonym of ignored) |
  `reprocessing`; substatuses `new | ongoing | regressed | escalating |
  archived_until_escalating | archived_forever | archived_until_condition_met`; others
  `assigned | unassigned | linked | unlinked | for_review` (the last one is confirmed only by a
  search snippet). There is no `is:unhandled` — use `error.unhandled:true`.
- `assigned:me | none | my_teams | #team-slug | <email|username>`;
  `assigned_or_suggested:`; `bookmarks:me`. `me` without a user in the request → an empty
  result, i.e. with an org/integration token `assigned:me` is useless.
- `level:error|warning|fatal|info|debug`, `release:<ver>|latest`, `firstRelease:`,
  `has:<tag>`, `age:-24h`, `firstSeen:`, `lastSeen:+30d`, `timesSeen:>100`,
  `issue.priority:high`, `issue.category:error`, `issue.type:`.
- `environment` is an endpoint parameter, not a query token. Free text matches
  partially against message/title. The negation `!key:value` is the parser standard (docs do not
  confirm it for issues).

## 4. The event

- Top-level: `id, eventID, groupID, projectID, size, entries, dist, message, title,
  location, culprit, user, contexts, sdk, context (extra), packages, type, metadata,
  tags[{key,value}], platform, dateCreated, dateReceived, errors, occurrence,
  fingerprints, groupingConfig, _meta, release{version,…}, userReport, sdkUpdates,
  resolvedWith, nextEventID, previousEventID`. **There is no top-level `environment`** — only
  the `environment` tag.
- `entries[]`: `{type, data}`. Types: `exception`, `stacktrace`, `threads`,
  `breadcrumbs`, `request`, `message`, `template`, `debugmeta`, `csp`, `hpkp`,
  `expectct`, `expectstaple`, `nel`, `spans`.
  - `exception.data`: `{values[], hasSystemFrames, excOmitted}`; value: `{type, value,
    mechanism{type, handled, synthetic, description, help_link, data, is_exception_group,
    exception_id, parent_id}, threadId, module, stacktrace, rawStacktrace}`.
  - `stacktrace`: `{frames[], framesOmitted, registers, hasSystemFrames}`. Frame:
    `filename, absPath, module, package, platform, instructionAddr, symbolAddr,
    function, rawFunction, symbol, context [[lineNo, text], …], lineNo, colNo, inApp,
    trust, errors, lock, sourceLink` + conditionally `vars`, `addrMode`,
    `map/origFunction/origAbsPath/origFilename/origLineNo/origColNo/mapUrl`,
    `symbolicatorStatus`. **The order of frames is oldest-first**; the Sentry UI reverses
    it for all platforms except python.
  - `threads`: `{values[{id, current, crashed, name, state, heldLocks, stacktrace}]}`.
  - `breadcrumbs`: `{values[{type, timestamp, level, message, category, data,
    event_id}]}` — there is no limit in the serializer (the SDK defaults to up to 100).
- Weight: cannot be estimated from the code; empirically heavy are `vars` in frames (python/php),
  `breadcrumbs` with `data`, `request.data/headers`, `contexts`. The `size` field comes from
  the server. `collapse=adjacentEvents` disables prev/next (a saving).
- `event_id` accepts `latest|oldest|recommended|<id>`; scope `event:read`.

## 5. The current user and assignedTo

- `GET /api/0/users/me/` — only with a Personal/OAuth token; org-token and
  internal-integration → 403 ("This action requires a user."). The response: `id, name,
  username, email, avatar, emails[]…`. There is no separate docs page.
- Alternative/check: `GET /api/0/` → `{version:"0", user: <user|null>,
  auth:{scopes:[…]}}` — `user` is null for an org-token; good for checking scopes.
- `assignedTo` in PUT: `<user_id>`, `user:<user_id>`, `<username>`, `<email>`,
  `team:<team_id>`; to unassign — `assignedTo: ""` (docs do not explicitly confirm). The response
  holds an ActorSerializer object.

## 6. Environments

- `GET /api/0/organizations/{org}/environments/?visibility=visible|hidden|all` →
  `[{id:"1", name}]`; scope `org:read`.
- Per-project: `GET /api/0/projects/{org}/{proj}/environments/` → `[{id, name,
  isHidden}]`; scope `project:read`.

## 7. Errors

- DRF standard: `{"detail": "<text>"}`. 401: `"Invalid token"` / `"Invalid org
  token"`. 403 no scope: "You do not have permission to perform this action."
  (the header `WWW-Authenticate: Bearer error="insufficient_scope"` is not set on 24.x/25.x).
  404: `"The requested resource does not exist"`.
- Sentry-specific: the nested form `{"detail": {"code": "sso-required", "message":
  "…", "extra": {…}}}` — codes `sso-required`(401), `2fa-required`(401),
  `member-disabled-over-limit`(401), `superuser-required`(403), `user-required`(403),
  `sudo-required`(401). **The parser accepts `detail` both as a string and as an object.**
- 429: `{"detail": "You are attempting to use this endpoint too frequently. Limit is
  {n} requests in {w} seconds"}` or "…Concurrency limit is {n}". **`Retry-After` is not
  set.** On all responses: `X-Sentry-Rate-Limit-Limit`, `-Remaining`, `-Reset`
  (unix seconds UTC), `-ConcurrentLimit`, `-ConcurrentRemaining`.
- "No org" → 404; the org exists but the token is not a member/has no scope → 403 with no distinguishable text.
  To tell scope problems apart reliably — `GET /api/0/` → `auth.scopes`.

## 8. Tokens and scopes

- Personal (User Auth) Token `sntryu_[a-f0-9]{64}` — scopes are set at creation;
  the only type that works with `users/me`, `assigned:me`, `bookmarks:me`,
  `hasSeen/isBookmarked`.
- Organization Token `sntrys_…` — the only scope `org:ci`; issues endpoints → 403.
  **Not suitable for the MVP** — warn on input by the prefix.
- Internal Integration token — no prefix, `[a-f0-9]{64}`; editable scopes;
  acts on behalf of the organization (no user → "me" functions are unavailable).
- Service account `sntrym_…` — new, for CI.
- Minimum scopes for the MVP: `event:read`, `event:write`, `org:read`, `member:read`,
  `project:read`.

## 9. Connection check / version

- Cheapest: `GET /api/0/` (without an org) → token + `auth.scopes` + `user`; then `GET
  /api/0/organizations/{org}/?detailed=0` (scope `org:read`) → `id, slug, name, status…`
  without projects/teams.
- The self-hosted version cannot be learned through the public API (`/api/0/` has only `version:"0"`;
  `/api/0/internal/environment/` is superuser-only and without a version; `/_health/` — 200/500).

## 10. Self-hosted vs sentry.io

- The URLs are the same: `create_group_urls()` is mounted under `^organizations/{org}/issues/`
  and under the legacy `^(?:issues|groups)/` ("deprecated for cellularization"). Shared subroutes:
  `events/`, `events/{latest|oldest|recommended|id}/`, `notes/`, `activities/`,
  `hashes/`, `tags/`, `attachments/`, `similar/`, `user-feedback/`, `current-release/`.
  Org-only: `autofix/`, `summarize/`, `related` (Seer).
- Seer/Autofix/summarize are unavailable on self-hosted (closed source); `seerFixabilityScore`
  and the like — null. `events/recommended/` exists on self-hosted.
- No version differences 24.x vs 25.x for issues were found; the risk is the absence of
  `substatus`/`priority` on early 24.x — handle as optional.

## Not found / not confirmed

- The default and maximum of `limit` in the search backend (docs: max 100).
- `expand=inbox` and `collapse=unhandled` are absent from the master code, although they are in docs.
- `is:for_review` is confirmed only by a search snippet.
- The Message interface external_type `message` — from the docs examples, not from the code.
- A way to learn the self-hosted version through the API; the actual sizes of event parts.
