import { t, tExists } from '../i18n.js';

/**
 * Текст ошибки для пользователя. Воркер кладёт стабильный код префиксом message: `[sentry_forbidden] Access denied
 * (403): detail` (ADR 0007). Известный код → перевод, `detail` Sentry (после первого ': ') — как есть;
 * неизвестный или без кода — message целиком.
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
