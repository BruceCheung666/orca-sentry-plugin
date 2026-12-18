// Sentry Web API client: all worker calls to Sentry go through request().
import { AsyncLocalStorage } from 'node:async_hooks';
import { SentryError } from './errors.mjs';

export const DEFAULT_TIMEOUT_MS = 15_000;
const abortScope = new AsyncLocalStorage();

/** Runs `fn` so that every Sentry request started inside it also stops when `signal` aborts (the MCP tool-call deadline). */
export const withAbort = (signal, fn) => abortScope.run(signal, fn);
const MAX_DETAIL = 300;

/** Connection host → API base: without trailing `/` and without an already entered `/api/0`. */
export function apiBase(url) {
  return String(url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/0$/, '');
}

/** Path relative to `/api/0/`; an array in query → repeated parameter (`id=A&id=B`), null/undefined are skipped. */
export function apiUrl(url, path = '', query) {
  const u = new URL(`${apiBase(url)}/api/0/${String(path).replace(/^\/+/, '')}`);
  for (const [k, v] of Object.entries(query || {})) {
    for (const item of Array.isArray(v) ? v : [v]) {
      if (item != null) {
        u.searchParams.append(k, String(item));
      }
    }
  }
  return u.toString();
}

/** Org-scoped path (guardrail 3): `organizations/{org}/<rest>`. */
export const orgPath = (org, rest = '') =>
  `organizations/${encodeURIComponent(org)}/${String(rest).replace(/^\/+/, '')}`;

/** `Link: <…>; rel="next"; results="true"; cursor="0:100:0", …` → { next: { cursor, results } | null, previous }. */
export function parseLink(header) {
  const out = { next: null, previous: null };
  for (const part of String(header || '').split(/,(?=\s*<)/)) {
    const attrs = {};
    for (const m of part.matchAll(/;\s*([a-z]+)="([^"]*)"/gi)) {
      attrs[m[1].toLowerCase()] = m[2];
    }
    if ((attrs.rel === 'next' || attrs.rel === 'previous') && attrs.cursor !== undefined) {
      out[attrs.rel] = { cursor: attrs.cursor, results: attrs.results === 'true' };
    }
  }
  return out;
}

/** Sentry `detail` is a string or an object `{ code, message, extra }`; → readable text. */
export function detailText(detail) {
  const text = typeof detail === 'string' ? detail : detail?.message || detail?.code || '';
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
}

const STATUS_TEXT = {
  400: 'Bad request',
  401: 'Token rejected',
  403: 'Access denied',
  404: 'Not found',
  429: 'Too many requests',
};
// Stable codes for translation in the panel (protocol.mjs ERROR_CODES); other statuses (400…) have no code.
const statusCode = (status) =>
  ({ 401: 'sentry_unauthorized', 403: 'sentry_forbidden', 404: 'sentry_not_found', 429: 'sentry_rate_limited' })[
    status
  ] || (status >= 500 ? 'sentry_unavailable' : undefined);

// The token must not end up in the error text even if the server (or a proxy) echoed the header back.
const scrub = (text, token) => (token && token.length >= 8 ? text.split(token).join('***') : text);

/**
 * conn: { url, token }. → { status, data, next, previous }; error → SentryError { status, detail, resetAt? };
 * network/timeout → status 0.
 */
export async function request(conn, path, { method = 'GET', query, body, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  let url;
  try {
    url = apiUrl(conn.url, path, query);
  } catch {
    throw new SentryError('Invalid Sentry URL', { status: 0, errorCode: 'invalid_url' });
  }
  const host = new URL(url).host;
  const headers = { Accept: 'application/json', 'User-Agent': 'orca-sentry' };
  if (conn.token) {
    headers.Authorization = `Bearer ${conn.token}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res;
  let text;
  const outer = abortScope.getStore();
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: outer ? AbortSignal.any([AbortSignal.timeout(timeoutMs), outer]) : AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (e) {
    const timedOut = e?.name === 'TimeoutError' || e?.cause?.name === 'TimeoutError' || outer?.aborted === true;
    const msg = timedOut
      ? `${host} did not respond within ${Math.round(timeoutMs / 1000)} s`
      : `${host} is unreachable: ${e?.cause?.message || e?.message || e}`;
    throw new SentryError(scrub(msg, conn.token), { status: 0, errorCode: timedOut ? 'timeout' : 'network_error' });
  }

  let json = null;
  let parsed = false;
  if (text) {
    try {
      json = JSON.parse(text);
      parsed = true;
    } catch {
      // not JSON: on an error only the status matters, on success a separate error follows below
    }
  }

  if (!res.ok) {
    const detail = parsed && json && typeof json === 'object' ? json.detail : undefined;
    const d = scrub(detailText(detail), conn.token);
    const extra = {};
    if (res.status === 429) {
      // Sentry does not set Retry-After; the window reset is in X-Sentry-Rate-Limit-Reset (unix seconds UTC).
      const reset = Number(res.headers.get('x-sentry-rate-limit-reset'));
      if (Number.isFinite(reset) && reset > 0) {
        extra.resetAt = reset * 1000;
      }
    }
    const head = `${STATUS_TEXT[res.status] || 'Sentry error'} (${res.status})`;
    // Shrink an object detail to { code, message }: `extra` can be large and the error goes to the panel.
    const safeDetail =
      typeof detail === 'string'
        ? d
        : detail && typeof detail === 'object'
          ? { code: String(detail.code ?? ''), message: d }
          : undefined;
    throw new SentryError(d ? `${head}: ${d}` : head, {
      status: res.status,
      detail: safeDetail,
      errorCode: statusCode(res.status),
      ...extra,
    });
  }
  if (text && !parsed) {
    throw new SentryError(`The response from ${host} does not look like the Sentry API (not JSON)`, {
      status: res.status,
      errorCode: 'bad_response',
    });
  }
  return { status: res.status, data: json, ...parseLink(res.headers.get('link')) };
}
