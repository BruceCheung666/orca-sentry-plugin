// Клиент Sentry Web API: все вызовы воркера к Sentry идут через request().
import { SentryError } from './errors.mjs';

export const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_DETAIL = 300;

/** Хост подключения → база API: без хвостовых `/` и без уже введённого `/api/0`. */
export function apiBase(url) {
  return String(url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/0$/, '');
}

/** Путь относительно `/api/0/`; массив в query → повтор параметра (`id=A&id=B`), null/undefined пропускаются. */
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

/** Org-scoped путь (guardrail 3): `organizations/{org}/<rest>`. */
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

/** `detail` Sentry — строка или объект `{ code, message, extra }`; → читаемый текст. */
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
// Стабильные коды для перевода в панели (protocol.mjs ERROR_CODES); прочие статусы (400…) — без кода.
const statusCode = (status) =>
  ({ 401: 'sentry_unauthorized', 403: 'sentry_forbidden', 404: 'sentry_not_found', 429: 'sentry_rate_limited' })[
    status
  ] || (status >= 500 ? 'sentry_unavailable' : undefined);

// Токен не должен попасть в текст ошибки даже если сервер (или прокси) эхом вернул заголовок.
const scrub = (text, token) => (token && token.length >= 8 ? text.split(token).join('***') : text);

/**
 * conn: { url, token }. → { status, data, next, previous }; ошибка → SentryError { status, detail, resetAt? };
 * сеть/таймаут → status 0.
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
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (e) {
    const timedOut = e?.name === 'TimeoutError' || e?.cause?.name === 'TimeoutError';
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
      // не JSON: на ошибке — только статус, на успехе — ниже отдельная ошибка
    }
  }

  if (!res.ok) {
    const detail = parsed && json && typeof json === 'object' ? json.detail : undefined;
    const d = scrub(detailText(detail), conn.token);
    const extra = {};
    if (res.status === 429) {
      // Sentry не ставит Retry-After — сброс окна в X-Sentry-Rate-Limit-Reset (unix seconds UTC).
      const reset = Number(res.headers.get('x-sentry-rate-limit-reset'));
      if (Number.isFinite(reset) && reset > 0) {
        extra.resetAt = reset * 1000;
      }
    }
    const head = `${STATUS_TEXT[res.status] || 'Sentry error'} (${res.status})`;
    // Объектный detail ужимаем до { code, message }: `extra` бывает большим, а ошибка уходит в панель.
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
