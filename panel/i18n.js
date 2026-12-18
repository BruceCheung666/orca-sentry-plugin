// Panel translations: an i18next subset without npm (ADR 0007). Catalogs are locales/{en,ru}.json; tools/build.mjs
// substitutes them into the placeholder below and inserts this file before app.js (`export` is stripped there).
// In Node (tests/i18n.test.mjs) the module is imported as is: createI18n(locale, catalogs), no window.

const FALLBACK = 'en';
const SUPPORTED = ['en', 'ru'];

// Substituted by tools/build.mjs from locales/*.json: do not edit by hand.
const I18N_CATALOGS = /*@catalogs*/ {} /*@end*/;

/** BCP-47 from the Orca setting -> supported language ('ru' | 'en'); unknown/empty -> 'en'. */
export function pickLocale(tag) {
  const lang = String(tag ?? '')
    .toLowerCase()
    .split(/[-_]/)[0];
  return SUPPORTED.includes(lang) ? lang : FALLBACK;
}

/** { a: { b: 'x' } } -> Map('a.b' -> 'x'): a key in code is a dotted path, plural forms are `key_one` etc. */
function flatten(tree, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(tree || {})) {
    if (v && typeof v === 'object') {
      flatten(v, `${prefix}${k}.`, out);
    } else {
      out.set(`${prefix}${k}`, String(v));
    }
  }
  return out;
}

const PLACEHOLDER = /\{\{\s*(\w+)\s*(?:,\s*(\w+)\s*)?\}\}/g;

export function createI18n(locale, catalogs) {
  const lang = pickLocale(locale);
  const dicts = [lang, FALLBACK]
    .filter((l, i, a) => a.indexOf(l) === i)
    .map((l) => ({ lang: l, map: flatten(catalogs?.[l]), rules: new Intl.PluralRules(l) }));
  const warned = new Set();
  const numberFormats = new Map();

  function fmtNumber(n, options) {
    const key = JSON.stringify(options ?? null);
    if (!numberFormats.has(key)) {
      numberFormats.set(key, new Intl.NumberFormat(lang, options));
    }
    return numberFormats.get(key).format(Number(n) || 0);
  }

  /** i18next v4: with a numeric count, `key_<category>`, then `key_other`, then `key`. */
  function lookup(key, params) {
    for (const { map, rules } of dicts) {
      const candidates =
        typeof params?.count === 'number' ? [`${key}_${rules.select(params.count)}`, `${key}_other`, key] : [key];
      for (const c of candidates) {
        if (map.has(c)) {
          return map.get(c);
        }
      }
    }
    return undefined;
  }

  /** Whether the key exists (in any plural form) in the language or in en. */
  const exists = (key) => lookup(key, { count: 1 }) !== undefined || lookup(key) !== undefined;

  /** `{{name}}` is substituted as text; `{{count, number}}` goes through Intl.NumberFormat. */
  function t(key, params) {
    const raw = lookup(key, params);
    if (raw === undefined) {
      if (!warned.has(key)) {
        warned.add(key);
        console.warn(`i18n: missing key "${key}"`);
      }
      return key;
    }
    return raw.replace(PLACEHOLDER, (whole, name, format) => {
      const v = params?.[name];
      if (v === undefined || v === null) {
        return whole;
      }
      return format === 'number' ? fmtNumber(v) : String(v);
    });
  }

  const dateFormat = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const relativeFormat = new Intl.RelativeTimeFormat(lang, { numeric: 'always', style: 'short' });

  /** ISO string | ms -> "Dec 17, 2026, 10:30"; invalid -> ''. */
  function fmtDate(ts) {
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? '' : dateFormat.format(d);
  }

  const UNITS = [
    [60, 'minute'],
    [3600, 'hour'],
    [86400, 'day'],
    [30 * 86400, 'month'],
    [365 * 86400, 'year'],
  ];
  /** Elapsed time: "5 min. ago"; under a minute -> `time.justNow`; invalid -> ''. */
  function fmtRelative(ts, now = Date.now()) {
    const ms = new Date(ts).getTime();
    if (!Number.isFinite(ms)) {
      return '';
    }
    const s = Math.max(0, (now - ms) / 1000);
    if (s < 60) {
      return t('time.justNow');
    }
    let i = 0;
    while (i < UNITS.length - 1 && s >= UNITS[i + 1][0]) {
      i++;
    }
    return relativeFormat.format(-Math.floor(s / UNITS[i][0]), UNITS[i][1]);
  }

  return { locale: lang, t, exists, fmtDate, fmtRelative, fmtNumber };
}

// The language comes from the Orca setting at frame load: there is no change event, the panel must be reloaded.
export const LOCALE = pickLocale(globalThis.window?.orca?.locale);
export const { t, exists: tExists, fmtDate, fmtRelative, fmtNumber } = createI18n(LOCALE, I18N_CATALOGS);
