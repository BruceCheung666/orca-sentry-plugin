import { t, tExists } from '../i18n.js';

/**
 * User-facing error text. The worker puts a stable code as a message prefix: `[sentry_forbidden] Access denied
 * (403): detail` (ADR 0007). Known code -> translation, Sentry `detail` (after the first ': ') as is;
 * unknown or no code: the whole message.
 */
export const ERROR_PREFIX = /^\[([a-z_]+)\] /;

export function errText(e) {
  const raw = e?.message || String(e);
  const m = ERROR_PREFIX.exec(raw);
  if (!m || !tExists(`error.${m[1]}`)) {
    return raw;
  }
  const rest = raw.slice(m[0].length);
  const i = rest.indexOf(': ');
  return i >= 0 ? `${t(`error.${m[1]}`)}: ${rest.slice(i + 2)}` : t(`error.${m[1]}`);
}

export const errCode = (e) => ERROR_PREFIX.exec(e?.message || '')?.[1];

/** A timeout or a network failure: the data on screen is probably fine, just not refreshed (ORC-58). */
export const isStaleError = (e) => ['timeout', 'network_error'].includes(errCode(e));
