import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createI18n, pickLocale } from '../panel/i18n.js';
import { KIT, MODULES } from '../tools/build.mjs';
import { ERROR_CODES } from '../worker/protocol.mjs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const catalogs = { en: JSON.parse(read('locales/en.json')), ru: JSON.parse(read('locales/ru.json')) };

function flat(tree, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(tree)) {
    if (v && typeof v === 'object') {
      flat(v, `${prefix}${k}.`, out);
    } else {
      out.set(`${prefix}${k}`, v);
    }
  }
  return out;
}
const en = flat(catalogs.en);
const ru = flat(catalogs.ru);
const PLURAL = /^(.+)_(zero|one|two|few|many|other)$/;
const base = (key) => PLURAL.exec(key)?.[1] ?? key;
const placeholders = (text) => [...text.matchAll(/\{\{\s*(\w+)/g)].map((m) => m[1]);

test('pickLocale: ru/en из BCP-47, остальное и пустое → en', () => {
  assert.equal(pickLocale('ru-RU'), 'ru');
  assert.equal(pickLocale('ru'), 'ru');
  assert.equal(pickLocale('RU_ru'), 'ru');
  assert.equal(pickLocale('en-GB'), 'en');
  assert.equal(pickLocale('de'), 'en');
  assert.equal(pickLocale(undefined), 'en');
  assert.equal(pickLocale(null), 'en');
  assert.equal(pickLocale(''), 'en');
});

test('t: плейсхолдеры {{name}}, {{count, number}}, неизвестный параметр остаётся как есть', () => {
  const { t } = createI18n('en', { en: { a: { hi: 'Hi {{name}}!', n: '{{count, number}} items', x: '{{who}}' } } });
  assert.equal(t('a.hi', { name: '<b>Bob</b>' }), 'Hi <b>Bob</b>!', 'без экранирования: в DOM только textContent');
  assert.equal(t('a.n', { count: 1234567 }), '1,234,567 items');
  assert.equal(t('a.x'), '{{who}}');
});

test('t: нет ключа в ru → берётся en; нет нигде → key и один console.warn на ключ', (ctx) => {
  const warn = ctx.mock.method(console, 'warn', () => {});
  const { t } = createI18n('ru', { en: { only: { en: 'English' } }, ru: { other: 'Русский' } });
  assert.equal(t('only.en'), 'English');
  assert.equal(t('other'), 'Русский');
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(t('no.such.key'), 'no.such.key');
  assert.equal(t('no.such.key'), 'no.such.key');
  assert.equal(t('no.other'), 'no.other');
  assert.equal(warn.mock.callCount(), 2);
});

test('плюрализация по Intl.PluralRules: ru 1/2/5/21, en 1/2', () => {
  const ruI = createI18n('ru', catalogs);
  const enI = createI18n('en', catalogs);
  const ruText = (n) => ruI.t('issues.eventsIn24h', { count: n });
  assert.equal(ruText(1), '1 событие за 24 ч');
  assert.equal(ruText(2), '2 события за 24 ч');
  assert.equal(ruText(5), '5 событий за 24 ч');
  assert.equal(ruText(21), '21 событие за 24 ч');
  assert.equal(enI.t('issues.eventsIn24h', { count: 1 }), '1 event in 24 h');
  assert.equal(enI.t('issues.eventsIn24h', { count: 2 }), '2 events in 24 h');
  assert.equal(enI.t('issues.eventsTitle', { count: 5 }), 'Events: 5', 'ключ без плюральных форм — по самому ключу');
});

test('Intl-форматирование с выбранным языком: числа, даты, относительное время', () => {
  const now = Date.parse('2026-12-17T10:00:00Z');
  const ago = (s) => new Date(now - s * 1000).toISOString();
  const ruI = createI18n('ru-RU', catalogs);
  const enI = createI18n('en-GB', catalogs);
  assert.equal(enI.locale, 'en');
  assert.equal(enI.fmtNumber(1234.5), '1,234.5');
  assert.notEqual(ruI.fmtNumber(1234.5), enI.fmtNumber(1234.5));
  assert.equal(ruI.fmtRelative(ago(10), now), 'только что');
  assert.equal(enI.fmtRelative(ago(10), now), 'just now');
  assert.match(ruI.fmtRelative(ago(5 * 60), now), /^5 мин\.? назад$/);
  assert.match(enI.fmtRelative(ago(5 * 60), now), /^5 min\.? ago$/);
  assert.match(ruI.fmtRelative(ago(3 * 86400), now), /^3 дн\.? назад$/);
  assert.equal(enI.fmtRelative('не дата', now), '');
  assert.match(enI.fmtDate('2026-12-17T10:00:00Z'), /2026/);
  assert.equal(ruI.fmtDate('мусор'), '');
});

test('каталоги: одинаковые наборы ключей в en и ru с учётом плюральных форм', () => {
  assert.deepEqual([...new Set([...en.keys()].map(base))].sort(), [...new Set([...ru.keys()].map(base))].sort());
  const forms = (map, b) =>
    [...map.keys()]
      .filter((k) => base(k) === b && PLURAL.test(k))
      .map((k) => PLURAL.exec(k)[2])
      .sort();
  for (const b of new Set([...en.keys()].map(base))) {
    const enForms = forms(en, b);
    if (enForms.length > 0) {
      assert.deepEqual(enForms, ['one', 'other'], `en ${b}: _one/_other`);
      assert.deepEqual(forms(ru, b), ['few', 'many', 'one', 'other'], `ru ${b}: _one/_few/_many/_other`);
    } else {
      assert.ok(ru.has(b) && en.has(b), `${b}: есть в обоих каталогах`);
    }
  }
});

test('каталоги: у пары en/ru одного ключа одинаковые наборы {{плейсхолдеров}}', () => {
  const ph = (map, b) =>
    [...new Set([...map.entries()].filter(([k]) => base(k) === b).flatMap(([, v]) => placeholders(v)))].sort();
  for (const b of new Set([...en.keys()].map(base))) {
    assert.deepEqual(ph(ru, b), ph(en, b), `плейсхолдеры ${b}`);
  }
  for (const [k, v] of [...en, ...ru]) {
    assert.equal(typeof v, 'string', `${k}: значение — строка`);
  }
});

test('каталоги: у каждого кода ошибок воркера есть error.<code> в обоих языках', () => {
  for (const code of ERROR_CODES) {
    assert.ok(en.has(`error.${code}`), `en error.${code}`);
    assert.ok(ru.has(`error.${code}`), `ru error.${code}`);
  }
  for (const k of en.keys()) {
    if (k.startsWith('error.')) {
      assert.ok(ERROR_CODES.includes(k.slice(6)), `${k}: код есть в ERROR_CODES`);
    }
  }
});

// Комментарии вырезаются: в проекте они на русском, а строки интерфейса — только через t().
const stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');

// Все модули панели из MODULES (tools/build.mjs); i18n.js — отдельный модуль со своими тестами.
test('модули панели: нет кириллицы вне комментариев; все литеральные ключи t() есть в en', () => {
  const keys = [];
  for (const file of MODULES) {
    const code = stripComments(read(`panel/${file}`));
    assert.deepEqual(code.match(/^.*[А-Яа-яЁё].*$/gm) ?? [], [], `кириллица в строках panel/${file}`);
    keys.push(...[...code.matchAll(/\bt\('([A-Za-z][\w.]*)'/g)].map((m) => m[1]));
  }
  assert.ok(keys.length > 50, 'ключи найдены');
  for (const key of keys) {
    assert.ok(en.has(key) || [...en.keys()].some((k) => base(k) === key), `t('${key}') — нет в en.json`);
  }
});

// В kit пользовательских строк нет: подписи приходят снаружи, сообщения исключений — для разработчика, на английском.
test('kit: нет t() и кириллицы вне комментариев', () => {
  for (const file of KIT) {
    const code = stripComments(read(file));
    assert.deepEqual(code.match(/^.*[А-Яа-яЁё].*$/gm) ?? [], [], `кириллица в строках ${file}`);
    assert.deepEqual(code.match(/(^|[^\w$.])t\(/gm) ?? [], [], `t() в ${file}`);
  }
});

test('worker/*.mjs: сообщения ошибок на английском (кириллица только в комментариях)', () => {
  for (const f of ['errors', 'connections', 'issues', 'sentry-api', 'main', 'chunk', 'protocol']) {
    const left = stripComments(read(`worker/${f}.mjs`)).match(/^.*[А-Яа-яЁё].*$/gm) ?? [];
    assert.deepEqual(left, [], `worker/${f}.mjs`);
  }
});
