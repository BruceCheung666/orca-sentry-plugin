// Переводы панели: подмножество i18next без npm (ADR 0007). Каталоги — locales/{en,ru}.json; tools/build.mjs
// подставляет их в плейсхолдер ниже и вставляет этот файл перед app.js (отсюда `export` срезается).
// В Node (tests/i18n.test.mjs) модуль импортируется как есть: createI18n(locale, catalogs) — без window.

const FALLBACK = 'en';
const SUPPORTED = ['en', 'ru'];

// Подставляется tools/build.mjs из locales/*.json — не редактировать руками.
const I18N_CATALOGS = /*@catalogs*/ {} /*@end*/;

/** BCP-47 из настройки Orca → поддерживаемый язык ('ru' | 'en'); неизвестный/пустой → 'en'. */
export function pickLocale(tag) {
  const lang = String(tag ?? '')
    .toLowerCase()
    .split(/[-_]/)[0];
  return SUPPORTED.includes(lang) ? lang : FALLBACK;
}

/** { a: { b: 'x' } } → Map('a.b' → 'x'): ключ в коде — путь через точку, плюральные формы — `key_one` и т.д. */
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

  /** i18next v4: при числовом count — `key_<категория>`, затем `key_other`, затем `key`. */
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

  /** Есть ли ключ (в любой плюральной форме) в языке или в en. */
  const exists = (key) => lookup(key, { count: 1 }) !== undefined || lookup(key) !== undefined;

  /** `{{name}}` — подстановка как текста; `{{count, number}}` — через Intl.NumberFormat. */
  function t(key, params) {
    const raw = lookup(key, params);
    if (raw === undefined) {
      if (!warned.has(key)) {
        warned.add(key);
        console.warn(`i18n: нет ключа «${key}»`);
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

  /** ISO-строка | мс → «17 дек. 2026 г., 10:30»; невалидное → ''. */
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
  /** Прошедшее время: «5 мин. назад» / «5 min. ago»; меньше минуты — `time.justNow`; невалидное → ''. */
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

// Язык — из настройки Orca при загрузке фрейма: события смены нет, нужна перезагрузка панели.
export const LOCALE = pickLocale(globalThis.window?.orca?.locale);
export const { t, exists: tExists, fmtDate, fmtRelative, fmtNumber } = createI18n(LOCALE, I18N_CATALOGS);
