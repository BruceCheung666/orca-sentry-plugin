import { t } from '../i18n.js';
import { h } from './dom.js';

// Карта scopes (ORC-10) — синхронно с SCOPES в worker/connections.mjs; section/level — как в форме токена Sentry.
const SCOPE_MAP = [
  {
    scope: 'event:read',
    section: 'Issue & Event',
    level: 'Read',
    gives: t('scopes.eventRead.gives'),
    required: true,
  },
  {
    scope: 'event:write',
    section: 'Issue & Event',
    level: 'Read & Write',
    gives: t('scopes.eventWrite.gives'),
  },
  {
    scope: 'org:read',
    section: 'Organization',
    level: 'Read',
    gives: t('scopes.orgRead.gives'),
    required: true,
  },
  { scope: 'project:read', section: 'Project', level: 'Read', gives: t('scopes.projectRead.gives'), required: true },
  { scope: 'member:read', section: 'Member', level: 'Read', gives: t('scopes.memberRead.gives') },
  { scope: 'team:read', section: 'Team', level: 'Read', gives: t('scopes.teamRead.gives') },
];

const scopeInfo = (scope) => SCOPE_MAP.find((s) => s.scope === scope);

/**
 * Контракт для действий над issue (ORC-7). conn — элемент connections.list (как state.conn).
 * can(conn, scope) → true | false | null; null — scopes не проверялись: действие считать разрешённым.
 * Неактивны при can(...) === false: Resolve/Archive/Unresolve/Bookmark/Mark as seen — 'event:write',
 * «Assign → участник» — 'member:read', «Assign → команда» — 'team:read'; «Assign to me» — только tokenKind 'user'.
 * scopeHint(scope) → текст для title неактивного пункта («нужен …» через раздел формы Sentry).
 */
export function can(conn, scope) {
  return Array.isArray(conn?.scopes) ? conn.scopes.includes(scope) : null;
}

export function scopeHint(scope) {
  const s = scopeInfo(scope);
  return s
    ? t('scopes.hint', { section: s.section, level: s.level, scope, gives: s.gives })
    : t('scopes.hintUnknown', { scope });
}

/** Недостающие scopes карты; null — не проверено. */
const missingScopes = (conn) =>
  Array.isArray(conn?.scopes) ? SCOPE_MAP.filter((s) => can(conn, s.scope) === false).map((s) => s.scope) : null;

export function scopeBadge(conn) {
  const missing = missingScopes(conn);
  if (!missing) {
    return h('span', { class: 'badge', title: t('scopes.notCheckedHint') }, t('scopes.notChecked'));
  }
  if (missing.length === 0) {
    return null;
  }
  const required = missing.some((s) => scopeInfo(s).required);
  return h(
    'span',
    { class: `badge scopes${required ? ' warn' : ''}`, title: missing.map(scopeHint).join('\n') },
    t('scopes.missing', { list: missing.join(', ') }),
  );
}

// Тексты warnings воркера — английские коды-фразы (connections.mjs); панель переводит известные.
export const warningText = (w) =>
  w === 'organization token has only org:ci scope'
    ? t('scopes.warning.orgToken')
    : w.startsWith('missing scope ')
      ? t('scopes.warning.missingScope', { scope: w.slice(14) })
      : w;

/** warnings → строки; недостающие scopes — по разделам формы Sentry с наибольшим нужным уровнем. */
export function warningLines(warnings) {
  const missing = new Set(warnings.filter((w) => w.startsWith('missing scope ')).map((w) => w.slice(14)));
  const sections = new Map();
  for (const s of SCOPE_MAP) {
    if (missing.has(s.scope)) {
      sections.set(s.section, [...(sections.get(s.section) || []), s]);
    }
  }
  return [
    ...warnings.filter((w) => !(w.startsWith('missing scope ') && scopeInfo(w.slice(14)))).map(warningText),
    ...[...sections].map(([section, list]) =>
      t('scopes.sectionNeeds', {
        section,
        level: list.at(-1).level,
        required: list.some((s) => s.required) ? t('scopes.required') : '',
        gives: list.map((s) => s.gives).join('; '),
      }),
    ),
  ];
}

export const scopeHelp = () =>
  h(
    'details',
    { class: 'scope-help' },
    h('summary', null, t('scopes.helpSummary')),
    h(
      'table',
      null,
      h(
        'tr',
        null,
        h('th', null, t('scopes.colSection')),
        h('th', null, t('scopes.colChoose')),
        h('th', null, t('scopes.colGives')),
      ),
      SCOPE_MAP.map((s) =>
        h('tr', null, h('td', null, s.section), h('td', null, s.level, s.required && ' *'), h('td', null, s.gives)),
      ),
    ),
    h('div', null, t('scopes.helpNote')),
  );
