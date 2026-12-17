// Панель Orca Sentry: plain JS без зависимостей, общий для сайдбара и (позже) таба.
// С воркером (worker/main.mjs) говорит через orca.plugin.request; имена хендлеров инлайнит build.

// Подставляется tools/build.mjs из worker/protocol.mjs — не редактировать руками.
const REQ = /*@protocol*/ {}; /*@end*/

/* ---------- DOM-примитивы: текст только через text node (guardrail 5) ---------- */
const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) {
        continue;
      }
      if (k === 'class') {
        el.className = v;
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(el.style, v);
      } else if (k.startsWith('on')) {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k in el && typeof v !== 'string') {
        el[k] = v;
      } else {
        el.setAttribute(k, v === true ? '' : v);
      }
    }
  }
  return append(el, children);
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) {
      continue;
    }
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const clear = (el) => {
  el.replaceChildren();
  return el;
};

// Статические SVG (stroke 24×24) — единственное место с innerHTML.
const ICONS = {
  bug: '<path d="M8 2l1.9 1.9M16 2l-1.9 1.9M9 7.1V6a3 3 0 0 1 6 0v1.1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6zM12 20v-9M6.5 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  plug: '<path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4"/>',
  external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  back: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  prev: '<path d="m15 18-6-6 6-6"/>',
  first: '<path d="m11 17-5-5 5-5M18 17l-5-5 5-5"/>',
  last: '<path d="m13 17 5-5-5-5M6 17l5-5-5-5"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  archive: '<path d="M3 4h18v4H3zM5 8v12h14V8M10 12h4"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  bookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
};
function icon(name, size = 14) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  })) {
    s.setAttribute(k, v);
  }
  s.innerHTML = ICONS[name] || '';
  return s;
}

/* ---------- транспорт к воркеру ---------- */
const hasOrca = typeof window.orca !== 'undefined';
// Открыто полноэкранным табом (custom editor), а не панелью сайдбара; ветвления — с табом (ORC-6).
const _IN_TAB = hasOrca && !!window.orca.document;

async function request(name, input, timeoutMs = 30000) {
  if (!hasOrca) {
    throw new Error(t('app.openInOrca'));
  }
  input = JSON.parse(JSON.stringify(input ?? {})); // Orca отклоняет undefined во входе как invalid input
  const send = async (name, input) => {
    if (window.orca.plugin?.request) {
      return await window.orca.plugin.request(name, input, { timeoutMs });
    }
    const r = await window.orca.host.call('plugin.request', { name, input, timeoutMs });
    return r.output;
  };
  try {
    const out = await send(name, input);
    // Ответ больше лимита Orca (1 MiB) приходит частями — дочитать и склеить.
    if (!out || typeof out !== 'object' || !out.__parts) {
      return out;
    }
    const { id, count } = out.__parts;
    let text = out.part;
    for (let index = 1; index < count; index++) {
      text += (await send(REQ.answerPart, { id, index })).part;
    }
    return JSON.parse(text);
  } catch (e) {
    if (/changed or is no longer approved/i.test(e?.message || '')) {
      pluginUpdated();
    }
    throw e;
  }
}

/**
 * Текст ошибки для пользователя. Воркер кладёт стабильный код префиксом message: `[sentry_forbidden] Access denied
 * (403): detail` (ADR 0007). Известный код → перевод, `detail` Sentry (после первого ': ') — как есть;
 * неизвестный или без кода — message целиком.
 */
const ERROR_PREFIX = /^\[([a-z_]+)\] /;
function errText(e) {
  const raw = e?.message || String(e);
  const m = ERROR_PREFIX.exec(raw);
  if (!m || !tExists(`error.${m[1]}`)) {
    return raw;
  }
  const rest = raw.slice(m[0].length);
  const i = rest.indexOf(': ');
  return i >= 0 ? `${t(`error.${m[1]}`)}: ${rest.slice(i + 2)}` : t(`error.${m[1]}`);
}
const errCode = (e) => ERROR_PREFIX.exec(e?.message || '')?.[1];

/** Плагин обновлён (или ждёт повторного одобрения): эта страница — старая, предложить перезагрузку. */
let updateShown = false;
function pluginUpdated() {
  if (updateShown) {
    return;
  }
  updateShown = true;
  $('#banner').append(
    h(
      'div',
      { class: 'update-bar' },
      icon('refresh', 13),
      h('span', { class: 'grow' }, t('update.message')),
      h('button', { class: 'btn sm primary', onClick: () => location.reload() }, t('common.reload')),
    ),
  );
}

/* ---------- обратная связь: тосты, диалоги, меню ---------- */
function toast(msg, kind = 'ok', ms, action) {
  const el = h(
    'div',
    { class: `toast ${kind}` },
    icon(kind === 'ok' ? 'check' : 'alert'),
    h('div', { class: 'grow' }, msg),
    action &&
      h(
        'button',
        {
          class: 'toast-act',
          onClick: (e) => {
            e.stopPropagation();
            el.remove();
            action.run();
          },
        },
        action.label,
      ),
  );
  el.addEventListener('click', () => el.remove());
  $('#toasts').append(el);
  setTimeout(() => el.remove(), ms ?? (kind === 'error' ? 9000 : 2600));
}

// У каждого оверлея и меню есть dispose (снимает слушатели, резолвит промис) — закрытие не оставляет висящих ожиданий.
function closeOverlays(sel = '.menu, .overlay') {
  document.querySelectorAll(sel).forEach((e) => {
    const d = e.dispose;
    e.dispose = null;
    if (d) {
      d();
    }
    e.remove();
  });
}
/** Клавиши обрабатывает только верхний оверлей и только если над ним нет меню. */
const isTopOverlay = (o) => {
  if (document.querySelector('.menu')) {
    return false;
  }
  const all = document.querySelectorAll('.overlay');
  return all[all.length - 1] === o;
};

/**
 * fields: [{ key, label, value, placeholder, hint, type: 'text'|'password'|'textarea'|'select'|'check', options: [[value, label]],
 * onInput(value, status) }] → значения или null. actions: [{ label, run(values, status) }] — доп. кнопки слева;
 * submit(values, status) — async: бросил → ошибка в статус-блоке, диалог остаётся открытым; иначе его результат.
 */
function dialog({
  title,
  message,
  fields = [],
  ok = t('common.ok'),
  danger = false,
  cancel = t('common.cancel'),
  stack = false,
  actions = [],
  submit,
}) {
  closeOverlays(stack ? '.menu' : undefined);
  return new Promise((resolve) => {
    const inputs = {};
    let closed = false;
    const values = () => {
      const out = {};
      for (const [k, el] of Object.entries(inputs)) {
        out[k] = el.type === 'checkbox' ? el.checked : el.value;
      }
      return out;
    };
    const done = (confirmed, result) => {
      if (closed) {
        return;
      }
      closed = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      if (!confirmed) {
        return resolve(null);
      }
      resolve(result === undefined ? values() : result);
    };
    const statusEl = h('div', { class: 'dialog-status', hidden: true });
    /** kind: ok|warn|error|busy; lines — строки под заголовком (текст из Sentry — только текстом). */
    const status = {
      show(kind, text, lines = []) {
        statusEl.hidden = false;
        statusEl.className = `dialog-status ${kind}`;
        clear(statusEl).append(
          icon(kind === 'ok' ? 'check' : kind === 'busy' ? 'refresh' : 'alert'),
          h(
            'div',
            { class: 'grow' },
            h('div', null, text),
            lines.map((l) => h('div', { class: 'status-line' }, l)),
          ),
        );
      },
      hide() {
        statusEl.hidden = true;
        clear(statusEl);
      },
    };
    const busy = (on) => {
      for (const b of form.querySelectorAll('button')) {
        b.disabled = on;
      }
    };
    const run = async (fn) => {
      busy(true);
      try {
        return { value: await fn(values(), status) };
      } catch (e) {
        status.show('error', errText(e));
        return null;
      } finally {
        busy(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape' && isTopOverlay(overlay)) {
        e.preventDefault();
        done(false);
      }
    };
    const form = h(
      'form',
      {
        class: 'dialog',
        onSubmit: async (e) => {
          e.preventDefault();
          if (!submit) {
            return done(true);
          }
          const r = await run(submit);
          if (r) {
            done(true, r.value);
          }
        },
      },
      h('h3', null, title),
      message && h('p', null, message),
    );
    for (const f of fields) {
      let el;
      if (f.type === 'check') {
        el = h('input', { type: 'checkbox', checked: !!f.value });
        form.append(h('label', { class: 'check' }, el, f.label));
      } else {
        if (f.type === 'select') {
          el = h(
            'select',
            null,
            f.options.map(([v, l]) => h('option', { value: v, selected: v === f.value }, l)),
          );
        } else if (f.type === 'textarea') {
          el = h('textarea', { placeholder: f.placeholder || '' }, f.value || '');
        } else {
          el = h('input', {
            type: f.type === 'password' ? 'password' : 'text',
            value: f.value || '',
            placeholder: f.placeholder || '',
            spellcheck: 'false',
            autocomplete: 'off',
          });
        }
        form.append(
          h('div', { class: 'field' }, h('label', null, f.label), el, f.hint && h('div', { class: 'hint' }, f.hint)),
        );
      }
      if (f.onInput) {
        el.addEventListener('input', () => f.onInput(el.value, status));
      }
      inputs[f.key] = el;
    }
    form.append(
      statusEl,
      h(
        'div',
        { class: 'buttons' },
        actions.map((a) => h('button', { type: 'button', class: 'btn', onClick: () => run(a.run) }, a.label)),
        actions.length > 0 && h('span', { class: 'grow' }),
        cancel && h('button', { type: 'button', class: 'btn', onClick: () => done(false) }, cancel),
        h('button', { type: 'submit', class: `btn ${danger ? 'danger solid' : 'primary'}` }, ok),
      ),
    );
    const overlay = h(
      'div',
      { class: `overlay${stack ? ' stacked' : ''}`, onMousedown: (e) => e.target === overlay && done(false) },
      form,
    );
    overlay.dispose = () => done(false);
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);
    const first =
      form.querySelector('input:not([type=checkbox]), textarea, select') || form.querySelector('button[type=submit]');
    first?.focus();
    first?.select?.();
  });
}

/** Подтверждение поверх открытого диалога ставится стопкой: «Отмена» возвращает в диалог нетронутым. */
const confirmBox = (title, message, ok = t('common.confirm'), danger = false) =>
  dialog({ title, message, ok, danger, stack: !!document.querySelector('.overlay') }).then((r) => r !== null);

/**
 * items: { label, icon, onClick, danger, disabled, hint, badge, title, search } | '-' | { header }; anchor — элемент
 * или { x, y }. opts.search — поле фильтра сверху: пункты сравниваются по `search ?? label`.
 */
function menu(anchor, items, opts = {}) {
  closeOverlays('.menu'); // меню может открыться из диалога — диалоги не трогаем
  const el = h('div', { class: `menu${opts.search ? ' searchable' : ''}`, role: 'menu' });
  const filter = opts.search && h('input', { type: 'search', class: 'menu-search', placeholder: opts.search });
  if (filter) {
    el.append(filter);
    filter.addEventListener('input', () => {
      const q = filter.value.trim().toLowerCase();
      for (const b of el.querySelectorAll(':scope > button[data-search]')) {
        b.hidden = !!q && !b.dataset.search.includes(q);
      }
    });
    filter.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        el.querySelector(':scope > button:not(:disabled):not([hidden])')?.click();
      }
    });
  }
  for (const it of items) {
    if (!it) {
      continue;
    }
    if (it === '-') {
      el.append(h('hr'));
    } else if (it.header) {
      el.append(h('div', { class: 'label' }, it.header));
    } else {
      el.append(
        h(
          'button',
          {
            class: it.danger ? 'danger' : null,
            disabled: !!it.disabled,
            title: it.title,
            'data-search': filter ? String(it.search ?? it.label).toLowerCase() : null,
            role: 'menuitem',
            onClick: () => {
              close();
              it.onClick();
            },
          },
          it.icon ? icon(it.icon) : h('span', { style: { width: '14px' } }),
          h('span', { class: 'grow ellipsis' }, it.label),
          it.badge != null && h('span', { class: 'menu-badge' }, it.badge),
          it.hint && h('span', { class: 'dim' }, it.hint),
        ),
      );
    }
  }
  document.body.append(el);
  const r =
    anchor instanceof Element
      ? anchor.getBoundingClientRect()
      : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  const mw = el.offsetWidth;
  const mh = el.offsetHeight;
  let top = r.bottom + 4;
  if (top + mh > innerHeight - 8) {
    top = Math.max(8, r.top - mh - 4);
  }
  el.style.left = `${Math.max(8, Math.min(r.right - mw, innerWidth - mw - 8))}px`;
  el.style.top = `${top}px`;

  const off = (e) => !el.contains(e.target) && close();
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
      if (anchor instanceof Element) {
        anchor.focus?.();
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const btns = [...el.querySelectorAll(':scope > button:not(:disabled):not([hidden])')];
      if (!btns.length) {
        return;
      }
      e.preventDefault();
      const i = btns.indexOf(document.activeElement);
      btns[e.key === 'ArrowDown' ? (i + 1) % btns.length : i <= 0 ? btns.length - 1 : i - 1].focus();
    }
  };
  // Слушатель клика вне меню — со следующего тика, иначе его поймает открывший клик.
  const timer = setTimeout(() => document.addEventListener('mousedown', off, true));
  document.addEventListener('keydown', onKey, true);
  function close() {
    clearTimeout(timer);
    document.removeEventListener('mousedown', off, true);
    document.removeEventListener('keydown', onKey, true);
    el.dispose = null;
    el.remove();
  }
  el.dispose = close;
  filter?.focus();
  return el;
}

/* ---------- тема: Orca отдаёт цвета переменными --orca-*, светлую определяем по яркости фона ---------- */
function syncTheme() {
  const probe = h('div', {
    style: { position: 'absolute', visibility: 'hidden', background: 'var(--orca-background, var(--bg))' },
  });
  document.body.append(probe);
  const m = getComputedStyle(probe).backgroundColor.match(/[\d.]+/g);
  probe.remove();
  if (!m || (m.length > 3 && +m[3] === 0)) {
    return;
  }
  const lin = (channel) => {
    const v = channel / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(+m[0]) + 0.7152 * lin(+m[1]) + 0.0722 * lin(+m[2]);
  document.documentElement.classList.toggle('light', lum > 0.4);
}

/* ---------- состояние и вьюхи ---------- */
// view 'issues' без активного подключения сам переключается на 'connections'; 'issue' — карточка (issueId, eventId).
const state = { view: 'issues', version: null, conn: null, selectedId: null, issueId: null, eventId: null };

/* ---------- подключения ---------- */
// Имя события воркера (worker/protocol.mjs EVENTS) — build инлайнит только REQUESTS.
const EV_CONNECTIONS_CHANGED = 'connections.changed';
const EV_ISSUES_CHANGED = 'issues.changed';
const TEST_TIMEOUT_MS = 40000; // два запроса к Sentry по 15 с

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
function can(conn, scope) {
  return Array.isArray(conn?.scopes) ? conn.scopes.includes(scope) : null;
}
function scopeHint(scope) {
  const s = scopeInfo(scope);
  return s
    ? t('scopes.hint', { section: s.section, level: s.level, scope, gives: s.gives })
    : t('scopes.hintUnknown', { scope });
}
/** Недостающие scopes карты; null — не проверено. */
const missingScopes = (conn) =>
  Array.isArray(conn?.scopes) ? SCOPE_MAP.filter((s) => can(conn, s.scope) === false).map((s) => s.scope) : null;
function scopeBadge(conn) {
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
const warningText = (w) =>
  w === 'organization token has only org:ci scope'
    ? t('scopes.warning.orgToken')
    : w.startsWith('missing scope ')
      ? t('scopes.warning.missingScope', { scope: w.slice(14) })
      : w;
/** warnings → строки; недостающие scopes — по разделам формы Sentry с наибольшим нужным уровнем. */
function warningLines(warnings) {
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
const scopeHelp = () =>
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
const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function showTestResult(status, res) {
  const lines = [
    res.org && t('connections.testOrg', { name: res.org.name, slug: res.org.slug }),
    res.user ? t('connections.testUser', { name: res.user.name || res.user.id }) : t('connections.testNoUser'),
    res.scopes.length > 0 && t('connections.testScopes', { list: res.scopes.join(', ') }),
  ].filter(Boolean);
  if (res.warnings.length > 0) {
    status.show('warn', res.ok ? t('connections.testWarn') : t('connections.testBad'), [
      ...warningLines(res.warnings),
      ...lines,
    ]);
  } else {
    status.show('ok', t('connections.testOk'), lines);
  }
}

async function editConnection(conn) {
  const isNew = !conn;
  const input = (v) => ({ id: conn?.id, name: v.name, url: v.url, org: v.org, token: v.token.trim() || undefined });
  const saved = await dialog({
    title: isNew ? t('connections.newTitle') : t('connections.editTitle'),
    ok: t('common.save'),
    fields: [
      { key: 'name', label: t('connections.fieldName'), value: conn?.name, placeholder: 'Prod' },
      {
        key: 'url',
        label: t('connections.fieldUrl'),
        value: conn?.url ?? 'https://sentry.io',
        placeholder: 'https://sentry.example.com',
        hint: t('connections.urlHint'),
      },
      { key: 'org', label: t('connections.fieldOrg'), value: conn?.org, placeholder: 'my-org' },
      {
        key: 'token',
        label: isNew ? t('connections.fieldToken') : t('connections.fieldTokenNew'),
        type: 'password',
        placeholder: isNew ? 'sntryu_…' : t('connections.tokenKeep'),
        hint: [t('connections.tokenHint'), scopeHelp()],
        onInput: (v, status) => {
          if (v.trim().startsWith('sntrys_')) {
            status.show('warn', warningText('organization token has only org:ci scope'));
          } else {
            status.hide();
          }
        },
      },
    ],
    actions: [
      {
        label: t('common.check'),
        run: async (v, status) => {
          status.show('busy', t('connections.testing'));
          showTestResult(status, await request(REQ.connectionsTest, input(v), TEST_TIMEOUT_MS));
        },
      },
    ],
    submit: (v) => request(REQ.connectionsSave, input(v)),
  });
  if (saved) {
    toast(isNew ? t('toast.connectionAdded') : t('toast.connectionSaved'));
    if (isNew && saved.connections.length === 1) {
      state.view = 'issues';
    }
    render();
  }
}

async function testConnection(conn) {
  try {
    const res = await request(REQ.connectionsTest, { id: conn.id }, TEST_TIMEOUT_MS);
    if (res.warnings.length > 0) {
      toast(`${conn.name}: ${warningLines(res.warnings).join('. ')}`, 'warn', 9000);
    } else if (res.org) {
      toast(t('connections.workingOrg', { name: conn.name, org: res.org.name }));
    } else {
      toast(t('connections.working', { name: conn.name }));
    }
  } catch (e) {
    toast(`${conn.name}: ${errText(e)}`, 'error');
  }
}

async function deleteConnection(conn) {
  if (
    !(await confirmBox(
      t('connections.deleteTitle'),
      t('connections.deleteMessage', { name: conn.name }),
      t('common.delete'),
      true,
    ))
  ) {
    return;
  }
  try {
    await request(REQ.connectionsDelete, { id: conn.id });
    toast(t('toast.connectionDeleted'));
  } catch (e) {
    toast(errText(e), 'error');
  }
  render();
}

async function setActiveConnection(conn) {
  try {
    await request(REQ.connectionsSetActive, { id: conn.id });
  } catch (e) {
    toast(errText(e), 'error');
  }
  render();
}

function connectionRow(conn, active) {
  const more = h(
    'button',
    {
      class: 'icon-btn',
      title: t('common.actions'),
      'aria-label': t('common.actions'),
      onClick: (e) => {
        e.stopPropagation();
        menu(more, [
          !active && { label: t('connections.makeActive'), icon: 'check', onClick: () => setActiveConnection(conn) },
          { label: t('common.check'), icon: 'plug', onClick: () => testConnection(conn) },
          { label: t('common.edit'), icon: 'edit', onClick: () => editConnection(conn) },
          '-',
          { label: t('common.delete'), icon: 'trash', danger: true, onClick: () => deleteConnection(conn) },
        ]);
      },
    },
    icon('more'),
  );
  return h(
    'div',
    {
      class: `conn${active ? ' active' : ''}`,
      role: 'button',
      tabindex: '0',
      title: active ? t('connections.activeTitle') : t('connections.makeActive'),
      onClick: () => !active && setActiveConnection(conn),
      onKeydown: (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && !active) {
          e.preventDefault();
          setActiveConnection(conn);
        }
      },
    },
    h('span', { class: 'conn-dot', 'aria-hidden': 'true' }),
    h(
      'div',
      { class: 'grow' },
      h('div', { class: 'conn-name ellipsis' }, conn.name),
      h('div', { class: 'conn-sub dim ellipsis' }, `${conn.org} · ${hostOf(conn.url)}`),
    ),
    !conn.hasToken && h('span', { class: 'badge warn', title: t('connections.noTokenHint') }, t('connections.noToken')),
    conn.hasToken && scopeBadge(conn),
    more,
  );
}

async function viewConnections(prefetched) {
  let data = prefetched;
  try {
    data ??= await request(REQ.connectionsList);
    state.conn = data.connections.find((c) => c.id === data.activeId) || null;
  } catch (e) {
    return h(
      'div',
      { class: 'view' },
      h(
        'div',
        { class: 'empty' },
        icon('alert', 28),
        h('div', { class: 'empty-title' }, t('connections.loadFailed')),
        h('p', null, errText(e)),
        h('button', { class: 'btn', onClick: () => render() }, icon('refresh'), t('common.retry')),
      ),
    );
  }
  if (data.connections.length === 0) {
    return h(
      'div',
      { class: 'view' },
      h(
        'div',
        { class: 'empty' },
        icon('bug', 28),
        h('div', { class: 'empty-title' }, t('connections.empty')),
        h('p', null, t('connections.emptyText')),
        h('button', { class: 'btn primary', onClick: () => editConnection() }, icon('plus'), t('common.add')),
      ),
    );
  }
  return h(
    'div',
    { class: 'view' },
    h(
      'div',
      { class: 'section-head' },
      h('span', { class: 'grow' }, t('connections.title')),
      h('button', { class: 'btn sm', onClick: () => editConnection() }, icon('plus'), t('common.add')),
    ),
    h(
      'div',
      { class: 'conn-list' },
      data.connections.map((c) => connectionRow(c, c.id === data.activeId)),
    ),
  );
}
/* ---------- список issues ---------- */
const PERIODS = [
  ['1h', t('periods.h1')],
  ['24h', t('periods.h24')],
  ['7d', t('periods.d7')],
  ['14d', t('periods.d14')],
  ['30d', t('periods.d30')],
  ['90d', t('periods.d90')],
];
const SORTS = [
  ['date', t('sorts.date')],
  ['new', t('sorts.new')],
  ['freq', t('sorts.freq')],
  ['user', t('sorts.user')],
];
const LEVELS = ['fatal', 'error', 'warning', 'info', 'debug'];
const DEFAULT_FILTERS = Object.freeze({
  query: 'is:unresolved',
  project: '',
  environment: '',
  statsPeriod: '24h',
  sort: 'date',
});
const SEARCH_DEBOUNCE_MS = 300;
// focus приходит на каждый возврат в панель из другого окна — не дёргать Sentry чаще.
const FOCUS_REFRESH_MS = 15000;
const LIST_TIMEOUT_MS = 20000;
const SVG_NS = 'http://www.w3.org/2000/svg';

// Опрос новых issues (ORC-8): время проверки и счётчик приходят событием воркера и ответом notify.check.
const notif = { checking: false, checkedAt: 0, unseen: 0 };
const CHECK_TIMEOUT_MS = 40000;

// gen растёт при каждой перезагрузке списка: «Ещё» от старого курсора не доклеивается к новому списку.
const iss = {
  connId: null,
  filters: { ...DEFAULT_FILTERS },
  items: [],
  next: null,
  loaded: false,
  error: null,
  loading: false,
  loadingMore: false,
  loadedAt: 0,
  gen: 0,
  lookups: { projects: [], environments: [] },
};

function resetIssues(connId) {
  Object.assign(iss, {
    connId,
    filters: { ...DEFAULT_FILTERS },
    items: [],
    next: null,
    loaded: false,
    error: null,
    loadingMore: false,
    loadedAt: 0,
    gen: iss.gen + 1,
    lookups: { projects: [], environments: [] },
  });
  state.selectedId = null;
  Object.assign(notif, { checkedAt: 0, unseen: 0 });
}

const listInput = (cursor) => ({
  connectionId: iss.connId,
  query: iss.filters.query,
  project: iss.filters.project ? [iss.filters.project] : [],
  environment: iss.filters.environment ? [iss.filters.environment] : [],
  statsPeriod: iss.filters.statsPeriod,
  sort: iss.filters.sort,
  cursor,
});

async function loadIssues() {
  const connId = iss.connId;
  const key = JSON.stringify(iss.filters);
  if (!connId) {
    return;
  }
  // После await контекст мог смениться (подключение, фильтры) — тогда результат выбрасываем.
  const stale = () => connId !== iss.connId || key !== JSON.stringify(iss.filters);
  try {
    const r = await request(REQ.issuesList, listInput(), LIST_TIMEOUT_MS);
    if (stale()) {
      return;
    }
    Object.assign(iss, { items: r.items, next: r.next, error: null });
  } catch (e) {
    if (stale()) {
      return;
    }
    iss.error = e;
  }
  Object.assign(iss, { loaded: true, loadedAt: Date.now(), loadingMore: false, gen: iss.gen + 1 });
  renderIssueList();
  if (!iss.error && notif.unseen) {
    notif.unseen = 0;
    renderNotifyBar();
  }
}

// Дедупликация: параллельный вызов не шлёт второй запрос, а ставит один отложенный повтор.
let refreshing = null;
let pendingRefresh = false;
function refreshAll() {
  if (refreshing) {
    pendingRefresh = true;
    return refreshing;
  }
  refreshing = (async () => {
    setLoading(true);
    try {
      do {
        pendingRefresh = false;
        await loadIssues();
      } while (pendingRefresh);
    } finally {
      refreshing = null;
      setLoading(false);
    }
  })();
  return refreshing;
}
function setLoading(on) {
  iss.loading = on;
  // Кнопка в шапке карточки — своя (reloadCard): фоновый рефреш списка её не трогает.
  if (state.view === 'issues') {
    $('#refresh-btn')?.classList.toggle('spin', on);
  }
}

async function loadMore() {
  if (!iss.next || iss.loadingMore) {
    return;
  }
  const { connId, gen } = iss;
  iss.loadingMore = true;
  renderIssueList();
  try {
    const r = await request(REQ.issuesList, listInput(iss.next.cursor), LIST_TIMEOUT_MS);
    if (connId !== iss.connId || gen !== iss.gen) {
      return;
    }
    const seen = new Set(iss.items.map((i) => i.id));
    iss.items = iss.items.concat(r.items.filter((i) => !seen.has(i.id)));
    iss.next = r.next;
  } catch (e) {
    if (connId === iss.connId && gen === iss.gen) {
      toast(errText(e), 'error');
    }
  } finally {
    if (connId === iss.connId && gen === iss.gen) {
      iss.loadingMore = false;
      renderIssueList();
    }
  }
}

async function loadLookups() {
  const connId = iss.connId;
  const [p, e] = await Promise.allSettled([
    request(REQ.projectsList, { connectionId: connId }),
    request(REQ.environmentsList, { connectionId: connId }),
  ]);
  if (connId !== iss.connId) {
    return;
  }
  if (p.status === 'fulfilled' && Array.isArray(p.value)) {
    iss.lookups.projects = p.value;
  }
  if (e.status === 'fulfilled' && Array.isArray(e.value)) {
    iss.lookups.environments = e.value;
  }
  const failed = [p, e].find((r) => r.status === 'rejected');
  fillSelect($('#f-project'), projectOptions(), failed?.reason);
  fillSelect($('#f-environment'), environmentOptions(), failed?.reason);
}

// Выбранное значение, которого (ещё) нет в справочнике, остаётся опцией — фильтр не сбрасывается молча.
const withCurrent = (opts, value) => (value && !opts.some(([v]) => v === value) ? [...opts, [value, value]] : opts);
const projectOptions = () =>
  withCurrent(
    [['', t('issues.allProjects')], ...iss.lookups.projects.map((p) => [p.id, p.slug || p.name])],
    iss.filters.project,
  );
const environmentOptions = () =>
  withCurrent(
    [['', t('issues.allEnvironments')], ...iss.lookups.environments.map((e) => [e.name, e.name])],
    iss.filters.environment,
  );

function fillSelect(el, options, error) {
  if (!el) {
    return;
  }
  const value = el.value;
  clear(el).append(...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  el.title = error ? t('issues.lookupFailed', { error: errText(error) }) : el.getAttribute('aria-label');
}

/* ---------- форматирование ---------- */
// Время и числа — Intl.* из i18n.js (fmtRelative/fmtDate/fmtNumber) с языком Orca.
const relTime = (iso) => fmtRelative(iso);
const absTime = (iso) => fmtDate(iso);
const fmtCount = (n) => {
  const v = Number(n) || 0;
  return v < 1000 ? fmtNumber(v) : fmtNumber(v, { notation: 'compact', maximumFractionDigits: 1 });
};

/** Sparkline из stats [[ts, n]…]: SVG через createElementNS, в атрибуты попадают только числа. */
function sparkline(stats, w = 56, ht = 18) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ width: w, height: ht, viewBox: `0 0 ${w} ${ht}`, class: 'spark' })) {
    svg.setAttribute(k, v);
  }
  const values = (Array.isArray(stats) ? stats : []).map((p) => Math.max(0, Number(p?.[1]) || 0));
  const base = document.createElementNS(SVG_NS, 'path');
  base.setAttribute('class', 'spark-base');
  base.setAttribute('d', `M0 ${ht - 0.5}H${w}`);
  svg.append(base);
  if (values.length > 0) {
    const max = Math.max(1, ...values);
    const bw = w / values.length;
    let d = '';
    values.forEach((v, i) => {
      if (v > 0) {
        const bh = Math.max(1.5, (v / max) * ht);
        d += `M${(i * bw).toFixed(2)} ${ht}V${(ht - bh).toFixed(2)}h${Math.max(bw - 1, 0.8).toFixed(2)}V${ht}z`;
      }
    });
    const bars = document.createElementNS(SVG_NS, 'path');
    bars.setAttribute('d', d);
    bars.setAttribute('fill', 'currentColor');
    svg.append(bars);
  }
  const title = document.createElementNS(SVG_NS, 'title');
  title.textContent = t('issues.eventsIn24h', { count: values.reduce((a, b) => a + b, 0) });
  svg.append(title);
  return svg;
}

async function openInSentry(url) {
  // permalink приходит из Sentry — открываем только http(s).
  if (!hasOrca || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    toast(t('issues.noLink'), 'error');
    return;
  }
  try {
    const r = await window.orca.host.call('shell.openExternal', { url });
    if (r?.opened === false) {
      toast(t('issues.openCancelled'), 'warn');
    }
  } catch (e) {
    toast(errText(e), 'error');
  }
}

function selectIssue(id) {
  state.selectedId = id;
  for (const row of document.querySelectorAll('.issue')) {
    row.classList.toggle('selected', row.dataset.id === id);
  }
  openIssue(id);
}

function issueRow(it) {
  const level = LEVELS.includes(it.level) ? it.level : 'other';
  const open = (e) => {
    e.stopPropagation();
    openInSentry(it.permalink);
  };
  const assignee = it.assignedTo?.name;
  // Решённая/архивная строка остаётся до следующего рефреша списка — зачёркнутой, со статусом (ORC-7).
  const closed = it.status && it.status !== 'unresolved';
  return h(
    'div',
    {
      class: `issue lvl-${level}${it.id === state.selectedId ? ' selected' : ''}${it.hasSeen ? '' : ' unseen'}${closed ? ' closed' : ''}`,
      role: 'button',
      tabindex: '0',
      'data-id': it.id,
      onClick: () => selectIssue(it.id),
      onContextmenu: (e) => {
        e.preventDefault();
        issueMenu({ x: e.clientX, y: e.clientY }, it);
      },
      onKeydown: (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault();
          selectIssue(it.id);
        }
      },
    },
    h(
      'div',
      { class: 'issue-main grow' },
      h('div', { class: 'issue-title ellipsis', title: it.title }, it.title || t('issues.untitled')),
      it.culprit && h('div', { class: 'issue-culprit ellipsis', title: it.culprit }, it.culprit),
      h(
        'div',
        { class: 'issue-meta' },
        h('button', { class: 'issue-short', title: t('common.openInSentry'), onClick: open }, it.shortId || it.id),
        closed && h('span', { class: `badge st-${it.status}` }, enumLabel('statuses', it.status)),
        it.isBookmarked && h('span', { class: 'issue-flag', title: t('card.bookmarked') }, icon('bookmark', 11)),
        it.project.slug && h('span', { class: 'ellipsis' }, it.project.slug),
        it.lastSeen &&
          h('span', { title: t('issues.lastEvent', { date: absTime(it.lastSeen) }) }, relTime(it.lastSeen)),
        assignee &&
          h(
            'span',
            { class: 'issue-assignee ellipsis', title: t('issues.assignedTo', { name: assignee }) },
            icon('user', 11),
            assignee,
          ),
      ),
    ),
    h(
      'div',
      { class: 'issue-side' },
      sparkline(it.stats),
      h(
        'div',
        { class: 'issue-counts' },
        h('span', { title: t('issues.eventsTitle', { count: Number(it.count) || 0 }) }, fmtCount(it.count)),
        h(
          'span',
          { title: t('issues.usersTitle', { count: Number(it.userCount) || 0 }) },
          icon('user', 11),
          fmtCount(it.userCount),
        ),
      ),
    ),
    h(
      'button',
      {
        class: 'icon-btn issue-open',
        title: t('common.openInSentry'),
        'aria-label': t('common.openInSentry'),
        onClick: open,
      },
      icon('external', 13),
    ),
    h(
      'button',
      {
        class: 'icon-btn issue-more',
        title: t('common.actions'),
        'aria-label': t('common.actions'),
        'aria-haspopup': 'menu',
        onClick: (e) => {
          e.stopPropagation();
          issueMenu(e.currentTarget, it);
        },
      },
      icon('more', 13),
    ),
  );
}

function issuesMessage(iconName, title, text, ...extra) {
  return h(
    'div',
    { class: 'empty' },
    icon(iconName, 28),
    h('div', { class: 'empty-title' }, title),
    text && h('p', null, text),
    extra,
  );
}

function renderIssueList(el = $('.issue-list')) {
  if (!el) {
    return;
  }
  if (!iss.loaded) {
    append(
      clear(el),
      Array.from({ length: 6 }, () => h('div', { class: 'issue-skel', 'aria-hidden': 'true' })),
    );
    return;
  }
  if (iss.error) {
    const e = iss.error;
    const denied = e?.status === 403 || errCode(e) === 'sentry_forbidden';
    clear(el).append(
      issuesMessage(
        'alert',
        t('issues.loadFailed'),
        errText(e),
        denied && h('p', { class: 'hint' }, t('issues.scopesHint')),
        h('button', { class: 'btn', onClick: () => refreshAll() }, icon('refresh'), t('common.retry')),
      ),
    );
    return;
  }
  if (iss.items.length === 0) {
    clear(el).append(issuesMessage('check', t('issues.empty'), t('issues.emptyHint')));
    return;
  }
  // append(), не Element.append: массив строк разворачивается, `null` вместо «Ещё» пропускается.
  append(clear(el), [
    iss.items.map(issueRow),
    iss.next &&
      h(
        'div',
        { class: 'more-row' },
        h(
          'button',
          { class: 'btn sm', disabled: iss.loadingMore, onClick: () => loadMore() },
          iss.loadingMore ? t('issues.loadingMore') : t('issues.loadMore'),
        ),
      ),
  ]);
}

function fillNotifyBar(bar) {
  // append() из h(), не bar.append: нативный append печатает `false` текстом.
  append(bar, [
    h(
      'button',
      { class: 'btn sm', disabled: notif.checking, onClick: checkNow },
      icon('bell', 13),
      t(notif.checking ? 'notify.checking' : 'notify.checkNow'),
    ),
    notif.unseen > 0 &&
      h(
        'button',
        { class: 'badge new', title: t('notify.newIssuesHint'), onClick: () => refreshAll() },
        t('notify.newIssues', { count: notif.unseen }),
      ),
    h(
      'span',
      { class: 'grow ellipsis notify-time' },
      notif.checkedAt ? t('notify.checkedAt', { time: fmtRelative(notif.checkedAt) }) : '',
    ),
  ]);
  return bar;
}
const notifyBar = () => fillNotifyBar(h('div', { class: 'notify-bar', id: 'notify-bar' }));
function renderNotifyBar() {
  const bar = $('#notify-bar');
  if (bar) {
    fillNotifyBar(clear(bar));
  }
}

async function checkNow() {
  if (notif.checking) {
    return;
  }
  notif.checking = true;
  renderNotifyBar();
  try {
    const r = await request(REQ.notifyCheck, {}, CHECK_TIMEOUT_MS);
    notif.checkedAt = r?.checkedAt || notif.checkedAt;
    toast(r?.fresh ? t('notify.checkDone', { count: r.fresh }) : t('notify.checkNone'));
  } catch (e) {
    toast(t('notify.checkFailed', { error: errText(e) }), 'error');
  } finally {
    notif.checking = false;
    renderNotifyBar();
  }
}

function issuesToolbar() {
  const f = iss.filters;
  const connId = iss.connId;
  let timer;
  const search = h('input', {
    type: 'search',
    value: f.query,
    placeholder: 'is:unresolved level:error …',
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': t('issues.search'),
    title: t('issues.searchHint'),
  });
  const apply = () => {
    clearTimeout(timer);
    const q = search.value.trim();
    if (connId === iss.connId && q !== iss.filters.query) {
      iss.filters.query = q;
      refreshAll();
    }
  };
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(apply, SEARCH_DEBOUNCE_MS);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      apply();
    }
  });
  const select = (key, options, label) => {
    const el = h(
      'select',
      {
        id: `f-${key}`,
        class: 'filter',
        title: label,
        'aria-label': label,
        onChange: () => {
          iss.filters[key] = el.value;
          refreshAll();
        },
      },
      options.map(([v, l]) => h('option', { value: v, selected: v === f[key] }, l)),
    );
    return el;
  };
  return h(
    'div',
    { class: 'toolbar' },
    h('label', { class: 'search' }, icon('search', 13), search),
    h(
      'div',
      { class: 'filters' },
      select('project', projectOptions(), t('issues.project')),
      select('environment', environmentOptions(), t('issues.environment')),
      select('statsPeriod', PERIODS, t('issues.period')),
      select('sort', SORTS, t('issues.sort')),
    ),
    notifyBar(),
  );
}

async function viewIssues() {
  let data;
  try {
    data = await request(REQ.connectionsList);
  } catch (e) {
    return h(
      'div',
      { class: 'view' },
      issuesMessage(
        'alert',
        t('connections.loadFailed'),
        errText(e),
        h('button', { class: 'btn', onClick: () => render() }, icon('refresh'), t('common.retry')),
      ),
    );
  }
  const conn = data.connections.find((c) => c.id === data.activeId);
  if (!conn) {
    state.view = 'connections';
    return viewConnections(data);
  }
  state.conn = conn;
  if (iss.connId !== conn.id) {
    resetIssues(conn.id);
  }
  // Возврат из карточки: список, «Ещё»-страницы и позиция — как были; перезагрузка урезала бы их до первой страницы.
  const scroll = backScroll;
  backScroll = null;
  const restore = scroll !== null && iss.loaded && !iss.error;
  const list = h('div', { class: 'issue-list' });
  renderIssueList(list);
  const node = h('div', { class: 'view issues-view' }, issuesToolbar(), list);
  // Загрузка — после вставки в DOM: обновления списка и селектов ищут элементы в документе.
  node.onMount = () => {
    loadLookups();
    if (restore) {
      $('#main').scrollTop = scroll;
    } else {
      refreshAll();
    }
  };
  return node;
}

/* ---------- карточка issue ---------- */
// Событие приходит урезанным воркером (worker/trim-event.mjs) — до 900 KiB, разбор может занять время.
const CARD_TIMEOUT_MS = 40000;
const CRUMB_LEVELS = ['fatal', 'error', 'warning', 'info', 'debug'];
// Позиция прокрутки списка при уходе в карточку; viewIssues восстанавливает её один раз.
let backScroll = null;
// issueSeq/eventSeq: ответ на устаревший запрос (другая issue, другое событие) не ложится поверх нового.
const card = {
  connId: null,
  issueId: null,
  issue: null,
  issueError: null,
  issueLoading: false,
  event: null,
  eventError: null,
  eventLoading: false,
  issueSeq: 0,
  eventSeq: 0,
  closed: new Set(), // свёрнутые секции — переживают переход между событиями и issues
  listScroll: 0,
};

function openIssue(id) {
  card.listScroll = $('#main').scrollTop;
  Object.assign(card, {
    connId: iss.connId,
    issueId: id,
    issue: null,
    issueError: null,
    event: null,
    eventError: null,
    issueSeq: card.issueSeq + 1,
    eventSeq: card.eventSeq + 1,
  });
  state.issueId = id;
  state.eventId = 'latest';
  go('issue');
}

function backToList() {
  backScroll = card.listScroll;
  card.issueSeq++;
  card.eventSeq++;
  Object.assign(card, { issueLoading: false, eventLoading: false });
  go('issues');
}

function setCardBusy() {
  $('#refresh-btn')?.classList.toggle('spin', card.issueLoading || card.eventLoading);
}

async function loadCardIssue() {
  const seq = ++card.issueSeq;
  card.issueLoading = true;
  setCardBusy();
  try {
    const r = await request(REQ.issuesGet, { connectionId: card.connId, id: card.issueId }, CARD_TIMEOUT_MS);
    if (seq !== card.issueSeq) {
      return;
    }
    Object.assign(card, { issue: r, issueError: null });
  } catch (e) {
    if (seq !== card.issueSeq) {
      return;
    }
    card.issueError = e;
  }
  card.issueLoading = false;
  setCardBusy();
  renderCardHead();
}

async function loadCardEvent(eventId) {
  const seq = ++card.eventSeq;
  state.eventId = eventId;
  card.eventLoading = true;
  setCardBusy();
  renderCardEvent();
  const input = { connectionId: card.connId, id: card.issueId, eventId };
  try {
    const r = await request(REQ.issuesEvent, input, CARD_TIMEOUT_MS);
    if (seq !== card.eventSeq) {
      return;
    }
    Object.assign(card, { event: r, eventError: null });
  } catch (e) {
    if (seq !== card.eventSeq) {
      return;
    }
    card.eventError = e;
  }
  card.eventLoading = false;
  setCardBusy();
  renderCardEvent();
}

function reloadCard() {
  loadCardIssue();
  loadCardEvent(state.eventId || 'latest');
}

/* --- части карточки: весь текст Sentry — text node через h() (guardrail 5) --- */
// null-дату Intl отформатировал бы как 1970 год.
const when = (iso, fmt = relTime) => (iso ? fmt(iso) : '—');
// 404 в карточке — не «проверьте URL/org» (подключение рабочее): issue удалена, событие вне срока хранения.
const cardErrText = (e, notFoundKey) => (errCode(e) === 'sentry_not_found' ? t(notFoundKey) : errText(e));
// Известное значение — перевод, неизвестное (новый статус Sentry) — как есть.
const enumLabel = (group, v) => (v && tExists(`card.${group}.${v}`) ? t(`card.${group}.${v}`) : v || '');

function section(key, title, body, count) {
  const el = h(
    'details',
    { class: 'sec', open: !card.closed.has(key) },
    h(
      'summary',
      null,
      icon('chevron', 12),
      h('span', { class: 'grow' }, title),
      count != null && h('span', { class: 'sec-count' }, fmtNumber(count)),
    ),
    h('div', { class: 'sec-body' }, body),
  );
  el.addEventListener('toggle', () => (el.open ? card.closed.delete(key) : card.closed.add(key)));
  return el;
}

function kvRows(rows) {
  const list = rows.filter(([, v]) => v != null && v !== '');
  return (
    list.length > 0 &&
    h(
      'table',
      { class: 'kv' },
      h(
        'tbody',
        null,
        list.map(([k, v]) => h('tr', null, h('th', null, k), h('td', null, v))),
      ),
    )
  );
}

function cardHead() {
  const it = card.issue;
  if (!it) {
    if (card.issueError) {
      return issuesMessage(
        'alert',
        t('card.issueFailed'),
        cardErrText(card.issueError, 'card.issueNotFound'),
        h('button', { class: 'btn', onClick: () => loadCardIssue() }, icon('refresh'), t('common.retry')),
      );
    }
    return h('div', { class: 'card-skel', 'aria-hidden': 'true' });
  }
  const assignee = it.assignedTo?.name;
  const release = (r) => r && h('span', { class: 'mono', title: r.version }, r.shortVersion || r.version);
  return h(
    'div',
    { class: 'card-head' },
    h('div', { class: 'card-title' }, it.title || t('issues.untitled')),
    it.culprit && h('div', { class: 'card-culprit' }, it.culprit),
    h(
      'div',
      { class: 'card-chips' },
      h('span', { class: `badge st-${it.status}` }, enumLabel('statuses', it.status)),
      it.substatus && h('span', { class: 'badge' }, enumLabel('substatuses', it.substatus)),
      it.priority && h('span', { class: 'badge', title: t('card.priority') }, enumLabel('priorities', it.priority)),
      h(
        'span',
        { class: 'badge', title: assignee ? t('issues.assignedTo', { name: assignee }) : t('card.unassigned') },
        icon('user', 11),
        assignee || t('card.unassigned'),
      ),
      it.isBookmarked && h('span', { class: 'badge' }, t('card.bookmarked')),
    ),
    cardActions(it),
    h(
      'div',
      { class: 'card-stats' },
      h('div', null, h('b', null, fmtCount(it.count)), h('span', null, t('card.events'))),
      h('div', null, h('b', null, fmtCount(it.userCount)), h('span', null, t('card.users'))),
      h(
        'div',
        { title: when(it.firstSeen, absTime) },
        h('b', null, when(it.firstSeen)),
        h('span', null, t('card.firstSeen')),
      ),
      h(
        'div',
        { title: when(it.lastSeen, absTime) },
        h('b', null, when(it.lastSeen)),
        h('span', null, t('card.lastSeen')),
      ),
    ),
    kvRows([
      [t('issues.project'), it.project?.slug],
      [t('card.firstRelease'), release(it.firstRelease)],
      [t('card.lastRelease'), release(it.lastRelease)],
    ]),
  );
}

function eventNav() {
  const ev = card.event;
  const busy = card.eventLoading;
  const btn = (name, label, eventId) =>
    h(
      'button',
      {
        class: 'icon-btn',
        title: label,
        'aria-label': label,
        disabled: busy || !eventId,
        onClick: () => loadCardEvent(eventId),
      },
      icon(name),
    );
  // latest/oldest недоступны, когда соседей в ту сторону нет: это и есть крайнее событие.
  return h(
    'div',
    { class: 'event-nav' },
    btn('first', t('card.oldest'), ev && !ev.previousEventID ? null : 'oldest'),
    btn('prev', t('card.prev'), ev?.previousEventID),
    btn('chevron', t('card.next'), ev?.nextEventID),
    btn('last', t('card.latest'), ev && !ev.nextEventID ? null : 'latest'),
    h(
      'span',
      { class: 'grow ellipsis event-id' },
      ev && !card.eventError && h('span', { class: 'mono', title: ev.eventID }, (ev.eventID || '').slice(0, 8)),
      ev?.dateCreated && !card.eventError && h('span', { title: when(ev.dateCreated, absTime) }, when(ev.dateCreated)),
    ),
    busy && h('span', { class: 'busy', role: 'status', title: t('card.loadingEvent') }, icon('refresh', 13)),
  );
}

function frameRow(f, open) {
  const file = f.filename || f.absPath || f.module || '';
  const loc = f.lineNo == null ? '' : f.colNo == null ? String(f.lineNo) : `${f.lineNo}:${f.colNo}`;
  const head = [
    h('span', { class: 'frame-file ellipsis' }, file),
    f.function && h('span', { class: 'frame-fn ellipsis' }, f.function),
    loc && h('span', { class: 'frame-loc' }, loc),
  ];
  const cls = `frame${f.inApp ? ' in-app' : ''}`;
  if (f.context.length === 0) {
    return h('div', { class: `${cls} no-ctx`, title: f.absPath || file }, h('div', { class: 'frame-head' }, head));
  }
  return h(
    'details',
    { class: cls, open },
    h('summary', { class: 'frame-head', title: f.absPath || file }, head),
    h(
      'div',
      { class: 'ctx' },
      f.context.map(([n, line]) =>
        h(
          'div',
          { class: `ctx-line${n === f.lineNo ? ' hl' : ''}` },
          h('span', { class: 'ln' }, String(n)),
          h('span', { class: 'code' }, line),
        ),
      ),
    ),
  );
}

// Цепочка системных кадров — одна свёрнутая строка «N system frames»; кадры строятся при первом раскрытии.
function systemGroup(frames) {
  const list = h('div', { class: 'frame-group-list', hidden: true });
  const btn = h(
    'button',
    {
      class: 'frame-group',
      'aria-expanded': 'false',
      onClick: () => {
        if (list.hidden && !list.firstChild) {
          append(
            list,
            frames.map((f) => frameRow(f, false)),
          );
        }
        list.hidden = !list.hidden;
        btn.setAttribute('aria-expanded', String(!list.hidden));
      },
    },
    icon('chevron', 12),
    t('card.systemFrames', { count: frames.length }),
  );
  return h('div', null, btn, list);
}

function framesList(frames) {
  // Нет ни одного in-app кадра — группировать нечего, показываем все (как Sentry).
  const grouped = frames.some((f) => f.inApp);
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length > 0) {
      out.push(systemGroup(run));
      run = [];
    }
  };
  for (const f of frames) {
    if (grouped && !f.inApp) {
      run.push(f);
      continue;
    }
    flush();
    out.push(frameRow(f, f.inApp));
  }
  flush();
  return h('div', { class: 'frames' }, out);
}

function stackBlock(title, value, unhandled, frames) {
  return h(
    'div',
    { class: 'exc' },
    h(
      'div',
      { class: 'exc-head' },
      h('span', { class: 'exc-type' }, title),
      unhandled && h('span', { class: 'badge warn' }, t('card.unhandled')),
    ),
    value && h('div', { class: 'exc-value' }, value),
    frames.length > 0 ? framesList(frames) : h('p', { class: 'dim' }, t('card.noFrames')),
  );
}

function stackSection(ev) {
  const values = ev.exception?.values ?? [];
  const blocks = values.map((v) =>
    stackBlock(v.type || t('card.stacktrace'), v.value, v.mechanism?.handled === false, v.frames),
  );
  // Без стека в исключении — стек упавшего/текущего потока (native, JVM).
  if (!values.some((v) => v.frames.length > 0)) {
    const th = (ev.threads?.values ?? []).find((x) => (x.crashed || x.current) && x.frames.length > 0);
    if (th) {
      const title = th.name || (th.id ? t('card.thread', { id: th.id }) : t('card.stacktrace'));
      blocks.push(stackBlock(title, null, false, th.frames));
    }
  }
  if (blocks.length === 0) {
    return null;
  }
  const order = ev.platform === 'python' ? t('card.oldestFirst') : t('card.newestFirst');
  return section('stack', t('card.stacktrace'), [h('p', { class: 'hint' }, order), blocks]);
}

function tagsSection(ev) {
  if (!ev.tags?.length) {
    return null;
  }
  return section(
    'tags',
    t('card.tags'),
    h(
      'div',
      { class: 'chips' },
      ev.tags.map((tg) =>
        h(
          'span',
          { class: 'chip', title: `${tg.key}: ${tg.value}` },
          h('span', { class: 'chip-k' }, tg.key),
          h('span', { class: 'chip-v' }, tg.value),
        ),
      ),
    ),
    ev.tags.length,
  );
}

const crumbTimeFormat = new Intl.DateTimeFormat(LOCALE, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
// timestamp — ISO-строка, у старых SDK — секунды числом.
const crumbDate = (ts) => new Date(typeof ts === 'number' ? ts * 1000 : ts);

function crumbsSection(ev) {
  const list = ev.breadcrumbs ?? [];
  if (list.length === 0) {
    return null;
  }
  const cut = ev.truncated?.breadcrumbs;
  const rows = list
    .slice()
    .reverse()
    .map((b) => {
      const d = crumbDate(b.timestamp);
      const valid = !Number.isNaN(d.getTime());
      const data = b.data ? JSON.stringify(b.data) : '';
      const level = CRUMB_LEVELS.includes(b.level) ? b.level : 'other';
      return h(
        'tr',
        { class: `crumb lvl-${level}` },
        h('td', { class: 'c-time', title: valid ? fmtDate(d) : null }, valid ? crumbTimeFormat.format(d) : ''),
        h('td', { class: 'c-cat ellipsis', title: b.category || b.type }, b.category || b.type || ''),
        h('td', { class: 'c-msg', title: data || null }, b.message || data),
      );
    });
  return section(
    'crumbs',
    t('card.breadcrumbs'),
    [
      cut && h('p', { class: 'hint' }, t('card.crumbsTrimmed', { kept: cut.kept, total: cut.total })),
      h(
        'table',
        { class: 'crumbs' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', null, t('card.crumbTime')),
            h('th', null, t('card.crumbCategory')),
            h('th', null, t('card.crumbMessage')),
          ),
        ),
        h('tbody', null, rows),
      ),
    ],
    list.length,
  );
}

const pairsText = (v) => (Array.isArray(v) ? v.map(([k, x]) => `${k}=${x ?? ''}`).join('&') : v);

function requestSection(ev) {
  const r = ev.request;
  if (!r || !(r.url || r.method)) {
    return null;
  }
  const data = r.data == null ? null : typeof r.data === 'string' ? r.data : JSON.stringify(r.data, null, 2);
  return section('request', t('card.request'), [
    h('div', { class: 'req-line mono' }, r.method && h('b', null, r.method), ' ', r.url),
    kvRows([
      [t('card.query'), pairsText(r.query)],
      [t('card.fragment'), r.fragment],
      [t('card.contentType'), r.inferredContentType],
    ]),
    r.headers?.length > 0 && h('div', { class: 'sub-title' }, t('card.headers')),
    kvRows(r.headers ?? []),
    data && h('div', { class: 'sub-title' }, t('card.body')),
    data && h('pre', { class: 'code-block' }, data),
  ]);
}

function contextSection(ev) {
  const c = ev.contexts ?? {};
  const nv = (x) => (x?.name ? [x.name, x.version].filter(Boolean).join(' ') : null);
  const u = ev.user;
  const user = u && [u.email || u.username || u.name || u.id, u.ipAddress].filter(Boolean).join(' · ');
  const rows = kvRows([
    [t('card.user'), user],
    [t('card.release'), ev.release && h('span', { class: 'mono', title: ev.release.version }, ev.release.version)],
    [t('card.os'), nv(c.os)],
    [t('card.browser'), nv(c.browser)],
    [t('card.runtime'), nv(c.runtime)],
    [t('card.device'), nv(c.device)],
    [t('card.platform'), ev.platform],
  ]);
  return rows ? section('context', t('card.context'), rows) : null;
}

function cardEvent() {
  const parts = [eventNav()];
  if (card.eventError) {
    parts.push(
      issuesMessage(
        'alert',
        t('card.eventFailed'),
        cardErrText(card.eventError, 'card.eventNotFound'),
        h(
          'button',
          { class: 'btn', onClick: () => loadCardEvent(state.eventId || 'latest') },
          icon('refresh'),
          t('common.retry'),
        ),
      ),
    );
  } else if (!card.event) {
    parts.push(h('div', { class: 'card-skel tall', 'aria-hidden': 'true' }));
  } else {
    const ev = card.event;
    parts.push(
      ev.truncated?.size && h('p', { class: 'hint trimmed' }, t('card.eventTrimmed')),
      ev.message && ev.message !== ev.title && h('pre', { class: 'event-message' }, ev.message),
      stackSection(ev),
      crumbsSection(ev),
      tagsSection(ev),
      requestSection(ev),
      contextSection(ev),
    );
  }
  return h('div', { class: `card-event${card.eventLoading && card.event ? ' loading' : ''}` }, parts);
}

function renderCardHead() {
  const el = $('.card-head-slot');
  if (el) {
    clear(el).append(cardHead());
    renderCardBar();
  }
}
function renderCardEvent() {
  const el = $('.card-event-slot');
  if (el) {
    clear(el).append(cardEvent());
  }
}

function cardBar() {
  const it = card.issue;
  const open = () => openInSentry(it?.permalink);
  return h(
    'div',
    { class: 'card-bar' },
    h('button', { class: 'btn sm', onClick: backToList }, icon('back', 13), t('card.back')),
    h('span', { class: 'grow ellipsis mono dim' }, it?.shortId || ''),
    it &&
      h(
        'button',
        { class: 'btn sm', title: t('common.openInSentry'), onClick: open },
        icon('external', 13),
        t('common.openInSentry'),
      ),
  );
}
function renderCardBar() {
  $('.card-bar')?.replaceWith(cardBar());
}

async function viewIssue() {
  let data;
  try {
    data = await request(REQ.connectionsList);
  } catch (e) {
    return h('div', { class: 'view' }, cardBar(), issuesMessage('alert', t('connections.loadFailed'), errText(e)));
  }
  const conn = data.connections.find((c) => c.id === data.activeId);
  // Подключение сменили или удалили, пока открыта карточка, — её issue из другой org: назад к списку.
  if (!conn || conn.id !== card.connId || !state.issueId) {
    state.view = 'issues';
    return viewIssues();
  }
  state.conn = conn;
  const fresh = card.issueId === state.issueId && (card.issue || card.issueError);
  const node = h(
    'div',
    { class: 'view card-view' },
    cardBar(),
    h('div', { class: 'card-head-slot' }, cardHead()),
    h('div', { class: 'card-event-slot' }, cardEvent()),
  );
  node.onMount = () => {
    if (!fresh) {
      $('#main').scrollTop = 0;
      reloadCard();
    }
  };
  return node;
}

/* ---------- действия над issue (ORC-7): patch строят только actions.*, мутация — только issues.update ---------- */
// EV_ISSUES_CHANGED: `{ ids, connectionId }` — после PUT (здесь); `{ fresh, checkedAt }` — поллер ORC-8 (notify-bar).
const UPDATE_TIMEOUT_MS = 40000; // PUT + перечитывание issues — запросы к Sentry по 15 с
// Строке списка из ответа берём только поля, которые меняют действия: в issues.get нет level/stats строки.
const ACTION_FIELDS = ['status', 'substatus', 'assignedTo', 'isBookmarked', 'hasSeen'];
// issues.changed от собственного PUT не перечитывает строки: иначе Resolve сразу убрал бы строку из is:unresolved.
const OWN_UPDATE_TTL_MS = 60000;
const MAX_CHANGED_READBACK = 10;
const ownUpdates = new Map(); // id → до какого момента событие считать своим
// Пока по id идёт действие, новые над ним не принимаются: двойной клик по Resolve иначе послал бы и Unresolve
// (кнопка на том же месте синхронно перерисовывается).
const pendingAct = new Set();
const isBusy = (id) => pendingAct.has(id);

/** Копии issue в панели для подключения: строка списка и открытая карточка (каждая — своего подключения). */
const issueCopies = (id, connectionId) =>
  [
    iss.connId === connectionId && iss.items.find((i) => i.id === id),
    card.connId === connectionId && card.issue?.id === id && card.issue,
  ].filter(Boolean);
// Bookmark, Mark as seen и «Мне» — per-user: у integration/org-токена Sentry их не хранит (research §2, ADR 0006).
const perUserToken = (conn) => conn?.tokenKind !== 'integration' && conn?.tokenKind !== 'org';
const isTimeout = (e) => errCode(e) === 'timeout' || e?.code === 'timeout' || /timed? ?out/i.test(e?.message || '');

function rerenderIssues(ids) {
  for (const row of document.querySelectorAll('.issue')) {
    const it = ids.includes(row.dataset.id) && iss.items.find((i) => i.id === row.dataset.id);
    if (it) {
      row.replaceWith(issueRow(it));
    }
  }
  if (state.view === 'issue' && ids.includes(card.issue?.id)) {
    renderCardHead();
  }
}

// Как Sentry выставляет substatus сам: unresolve → ongoing, архив на срок → until condition met.
function optimisticFields(patch, assignee) {
  const out = {};
  if (patch.status) {
    out.status = patch.status;
    out.substatus =
      patch.substatus ??
      (patch.status === 'unresolved' ? 'ongoing' : patch.status === 'ignored' ? 'archived_until_condition_met' : null);
  }
  if ('assignedTo' in patch) {
    out.assignedTo = assignee ?? null;
  }
  for (const k of ['isBookmarked', 'hasSeen']) {
    if (k in patch) {
      out[k] = patch[k];
    }
  }
  return out;
}

function applyFresh(fresh, connectionId) {
  const row = iss.connId === connectionId && iss.items.find((i) => i.id === fresh.id);
  if (row) {
    for (const k of ACTION_FIELDS) {
      row[k] = fresh[k];
    }
  }
  if (card.connId === connectionId && card.issue?.id === fresh.id) {
    card.issue = fresh;
  }
}

// Таймаут не значит «не применилось»: PUT мог дойти до Sentry — вместо отката перечитываем фактическое состояние.
async function rereadIssues(ids, connectionId) {
  const res = await Promise.allSettled(ids.map((id) => request(REQ.issuesGet, { connectionId, id }, CARD_TIMEOUT_MS)));
  if (state.conn?.id !== connectionId) {
    return;
  }
  for (const r of res) {
    if (r.status === 'fulfilled' && r.value?.id) {
      applyFresh(r.value, connectionId);
    }
  }
}

/**
 * Оптимистично меняет строку и карточку, шлёт issues.update; ошибка — откат и тост. connectionId фиксируется при
 * рисовании кнопки/меню: сменили подключение, пока открыт confirm или меню, — ничего не шлём.
 */
async function updateIssues(ids, patch, { connectionId, done, assignee } = {}) {
  if (!connectionId || state.conn?.id !== connectionId || ids.some(isBusy)) {
    return;
  }
  const snapshots = [];
  for (const id of ids) {
    pendingAct.add(id);
    ownUpdates.set(id, Date.now() + OWN_UPDATE_TTL_MS);
    for (const copy of issueCopies(id, connectionId)) {
      snapshots.push([copy, Object.fromEntries(ACTION_FIELDS.map((k) => [k, copy[k]]))]);
      Object.assign(copy, optimisticFields(patch, assignee));
    }
  }
  rerenderIssues(ids);
  const sameConn = () => state.conn?.id === connectionId;
  try {
    const r = await request(REQ.issuesUpdate, { connectionId, ids, patch }, UPDATE_TIMEOUT_MS);
    if (sameConn()) {
      for (const fresh of r?.updated || []) {
        applyFresh(fresh, connectionId);
      }
    }
    toast(done);
  } catch (e) {
    if (isTimeout(e)) {
      toast(t('actions.timeoutRechecked'), 'error');
      await rereadIssues(ids, connectionId);
    } else {
      if (sameConn()) {
        for (const [copy, before] of snapshots) {
          Object.assign(copy, before);
        }
      }
      // 403 на PUT — почти всегда нет event:write (снимок scopes мог устареть, ADR 0006): подсказываем, что выдать.
      const forbidden = e?.status === 403 || errCode(e) === 'sentry_forbidden';
      toast(forbidden ? `${errText(e)}. ${scopeHint('event:write')}` : errText(e), 'error');
    }
  } finally {
    for (const id of ids) {
      pendingAct.delete(id);
    }
  }
  rerenderIssues(ids);
}

const ARCHIVE_FOR = [
  [60, 'actions.archiveForHours', 1],
  [1440, 'actions.archiveForHours', 24],
  [10080, 'actions.archiveForDays', 7],
];

/**
 * Именованные действия (контракт ORC-7): единственное место, где собирается patch для issues.update.
 * actions.<name>(ids, arg, connectionId) — connectionId подключения, на котором нарисованы кнопка или меню.
 */
const actions = {
  resolve: (ids, _arg, connectionId) =>
    updateIssues(ids, { status: 'resolved' }, { connectionId, done: t('actions.done.resolved') }),
  resolveNextRelease: (ids, _arg, connectionId) =>
    updateIssues(
      ids,
      { status: 'resolved', statusDetails: { inNextRelease: true } },
      { connectionId, done: t('actions.done.resolvedNextRelease') },
    ),
  archiveUntilEscalating: (ids, _arg, connectionId) =>
    updateIssues(
      ids,
      { status: 'ignored', substatus: 'archived_until_escalating' },
      { connectionId, done: t('actions.done.archived') },
    ),
  archiveForever: async (ids, _arg, connectionId) => {
    const ok = await confirmBox(
      t('actions.archiveForeverTitle'),
      t('actions.archiveForeverText'),
      t('actions.archiveForeverOk'),
      true,
    );
    if (ok) {
      await updateIssues(
        ids,
        { status: 'ignored', substatus: 'archived_forever' },
        { connectionId, done: t('actions.done.archived') },
      );
    }
  },
  archiveFor: (ids, minutes, connectionId) =>
    updateIssues(
      ids,
      { status: 'ignored', statusDetails: { ignoreDuration: minutes } },
      { connectionId, done: t('actions.done.archived') },
    ),
  unresolve: (ids, _arg, connectionId) =>
    updateIssues(ids, { status: 'unresolved' }, { connectionId, done: t('actions.done.unresolved') }),
  // actor: { type: 'user'|'team', id, name } | null — снять назначение.
  assign: (ids, actor, connectionId) =>
    updateIssues(
      ids,
      { assignedTo: actor ? `${actor.type}:${actor.id}` : '' },
      {
        connectionId,
        assignee: actor,
        done: actor ? t('actions.done.assigned', { name: actor.name }) : t('actions.done.unassigned'),
      },
    ),
  bookmark: (ids, on, connectionId) =>
    updateIssues(
      ids,
      { isBookmarked: on },
      { connectionId, done: on ? t('actions.done.bookmarked') : t('actions.done.unbookmarked') },
    ),
  markSeen: (ids, _arg, connectionId) =>
    updateIssues(ids, { hasSeen: true }, { connectionId, done: t('actions.done.seen') }),
};

/** Неактивность по scopes (can() из ORC-10): null — не проверено, действие разрешено; 403 всё равно ловим. */
const deniedBy = (scope) => (can(state.conn, scope) === false ? { disabled: true, title: scopeHint(scope) } : {});

function archiveItems(ids, connectionId) {
  return [
    {
      label: t('actions.archiveUntilEscalating'),
      onClick: () => actions.archiveUntilEscalating(ids, null, connectionId),
    },
    ...ARCHIVE_FOR.map(([minutes, key, count]) => ({
      label: t(key, { count }),
      onClick: () => actions.archiveFor(ids, minutes, connectionId),
    })),
    '-',
    {
      label: t('actions.archiveForever'),
      danger: true,
      onClick: () => actions.archiveForever(ids, null, connectionId),
    },
  ];
}

/** Контекстное меню строки (ПКМ и «⋯»); подменю Archive и Assign открываются на месте того же якоря. */
function issueMenu(anchor, it) {
  const ids = [it.id];
  const conn = state.conn;
  const connectionId = conn?.id;
  const run = (name, arg) => () => actions[name](ids, arg, connectionId);
  // Пока по issue идёт действие — пункты неактивны (без подсказки scopes: дело не в правах).
  const w = isBusy(it.id) ? { disabled: true } : deniedBy('event:write');
  const open = it.status === 'unresolved';
  const perUser = perUserToken(conn);
  menu(anchor, [
    it.status !== 'resolved' && { label: t('actions.resolve'), icon: 'check', ...w, onClick: run('resolve') },
    it.status !== 'resolved' && { label: t('actions.resolveNextRelease'), ...w, onClick: run('resolveNextRelease') },
    open && {
      label: t('actions.archive'),
      icon: 'archive',
      hint: '›',
      ...w,
      onClick: () => menu(anchor, archiveItems(ids, connectionId)),
    },
    !open && { label: t('actions.unresolve'), icon: 'undo', ...w, onClick: run('unresolve') },
    '-',
    { label: t('actions.assign'), icon: 'user', hint: '›', ...w, onClick: () => assignMenu(anchor, it) },
    perUser && {
      label: it.isBookmarked ? t('actions.unbookmark') : t('actions.bookmark'),
      icon: 'bookmark',
      ...w,
      onClick: run('bookmark', !it.isBookmarked),
    },
    perUser && !it.hasSeen && { label: t('actions.markSeen'), icon: 'eye', ...w, onClick: run('markSeen') },
    '-',
    { label: t('common.openInSentry'), icon: 'external', onClick: () => openInSentry(it.permalink) },
  ]);
}

/** Assign: «Мне» (если users.me не null), «Снять», участники с поиском, команды. Справочники кэширует воркер. */
async function assignMenu(anchor, it) {
  const conn = state.conn;
  const connectionId = conn?.id;
  const loading = menu(anchor, [{ label: t('actions.loading'), disabled: true }]);
  const ask = (name, scope) =>
    can(conn, scope) === false ? Promise.resolve(null) : request(name, { connectionId }, LIST_TIMEOUT_MS);
  // users/me знает только personal token (ADR 0006): у integration/org-токена «Мне» не спрашиваем вовсе.
  const [members, teams, me] = await Promise.allSettled([
    ask(REQ.membersList, 'member:read'),
    ask(REQ.teamsList, 'team:read'),
    perUserToken(conn) ? request(REQ.usersMe, { connectionId }, LIST_TIMEOUT_MS) : Promise.resolve(null),
  ]);
  // Меню закрыли, пока грузились справочники, или сменилось подключение — не открывать заново.
  if (!loading.isConnected || state.conn?.id !== connectionId) {
    return;
  }
  const ids = [it.id];
  const cur = it.assignedTo;
  const isCur = (type, id) => cur?.type === type && cur.id === id;
  const assignTo = (actor) => () => actions.assign(ids, actor, connectionId);
  const group = (header, scope, res, toItem) => {
    if (can(conn, scope) === false) {
      return [{ header }, { label: t('actions.noAccess'), disabled: true, title: scopeHint(scope) }];
    }
    if (res.status === 'rejected') {
      return [{ header }, { label: errText(res.reason), disabled: true, title: errText(res.reason) }];
    }
    const list = res.value || [];
    return [{ header }, ...(list.length ? list.map(toItem) : [{ label: t('actions.nobody'), disabled: true }])];
  };
  const meUser = me.status === 'fulfilled' && me.value;
  menu(
    anchor,
    [
      meUser && {
        label: t('actions.assignMe'),
        icon: 'user',
        disabled: isCur('user', meUser.id),
        search: `${t('actions.assignMe')} ${meUser.name}`,
        onClick: assignTo({ type: 'user', id: meUser.id, name: meUser.name }),
      },
      cur && { label: t('actions.unassign'), icon: 'close', onClick: assignTo(null) },
      ...group(t('actions.members'), 'member:read', members, (m) => ({
        label: m.name || m.email,
        title: m.email,
        search: `${m.name} ${m.email}`,
        disabled: isCur('user', m.userId),
        onClick: assignTo({ type: 'user', id: m.userId, name: m.name || m.email }),
      })),
      ...group(t('actions.teams'), 'team:read', teams, (tm) => ({
        label: `#${tm.slug}`,
        title: tm.name,
        search: `${tm.slug} ${tm.name}`,
        disabled: isCur('team', tm.id),
        onClick: assignTo({ type: 'team', id: tm.id, name: tm.slug }),
      })),
    ],
    { search: t('actions.searchPeople') },
  );
}

/** Кнопки действий в карточке: Resolve/Unresolve, Archive, Assign, «⋯». */
function cardActions(it) {
  const ids = [it.id];
  const connectionId = card.connId;
  const busy = isBusy(it.id);
  const w = busy ? { disabled: true } : deniedBy('event:write');
  const btn = (label, iconName, onClick, extra = {}) =>
    h(
      'button',
      { class: 'btn sm', type: 'button', ...w, ...extra, onClick: (e) => onClick(e.currentTarget) },
      icon(iconName, 13),
      label,
    );
  const open = it.status === 'unresolved';
  return h(
    'div',
    { class: 'card-actions' },
    open
      ? [
          btn(t('actions.resolve'), 'check', () => actions.resolve(ids, null, connectionId)),
          btn(t('actions.archive'), 'archive', (el) => menu(el, archiveItems(ids, connectionId)), {
            'aria-haspopup': 'menu',
          }),
        ]
      : btn(t('actions.unresolve'), 'undo', () => actions.unresolve(ids, null, connectionId)),
    btn(t('actions.assign'), 'user', (el) => assignMenu(el, it), { 'aria-haspopup': 'menu' }),
    h(
      'button',
      {
        class: 'icon-btn',
        type: 'button',
        disabled: busy,
        title: t('common.actions'),
        'aria-label': t('common.actions'),
        'aria-haspopup': 'menu',
        onClick: (e) => issueMenu(e.currentTarget, it),
      },
      icon('more', 14),
    ),
  );
}

/** issues.changed { ids, connectionId } из другой панели (сайдбар ↔ таб) — перечитать затронутые строки и карточку. */
async function refreshChanged(ids, connectionId) {
  if (!connectionId || state.conn?.id !== connectionId) {
    return;
  }
  const now = Date.now();
  const foreign = ids.filter((id) => {
    const own = ownUpdates.get(id);
    if (own) {
      ownUpdates.delete(id);
    }
    return !(own > now) && issueCopies(id, connectionId).length > 0;
  });
  const res = await Promise.allSettled(
    foreign.slice(0, MAX_CHANGED_READBACK).map((id) => request(REQ.issuesGet, { connectionId, id }, CARD_TIMEOUT_MS)),
  );
  if (state.conn?.id !== connectionId) {
    return;
  }
  for (const r of res) {
    if (r.status === 'fulfilled' && r.value?.id && !isBusy(r.value.id)) {
      applyFresh(r.value, connectionId);
    }
  }
  rerenderIssues(foreign);
}

const views = { connections: viewConnections, issues: viewIssues, issue: viewIssue };
const go = (view) => {
  state.view = view;
  render();
};

function renderHeader() {
  const onIssues = state.view === 'issues' && state.conn;
  const onCard = state.view === 'issue' && state.conn;
  clear($('#header')).append(
    icon('bug', 16),
    h('span', { class: 'title' }, 'Sentry'),
    state.conn
      ? h('span', { class: 'conn-label grow ellipsis', title: state.conn.name }, state.conn.name)
      : h('span', { class: 'grow' }),
    state.version && h('span', { class: 'version' }, `v${state.version}`),
    (onIssues || onCard) &&
      h(
        'button',
        {
          id: 'refresh-btn',
          class: `icon-btn${(onCard ? card.issueLoading || card.eventLoading : iss.loading) ? ' spin' : ''}`,
          title: t('common.refresh'),
          'aria-label': t('common.refresh'),
          onClick: () => (onCard ? reloadCard() : refreshAll()),
        },
        icon('refresh'),
      ),
    onIssues || onCard
      ? h(
          'button',
          {
            class: 'icon-btn',
            title: t('connections.title'),
            'aria-label': t('connections.title'),
            onClick: () => go('connections'),
          },
          icon('plug'),
        )
      : state.view === 'connections' &&
          state.conn &&
          h(
            'button',
            {
              class: 'icon-btn',
              title: t('issues.backToList'),
              'aria-label': t('issues.backToList'),
              onClick: () => go('issues'),
            },
            icon('list'),
          ),
  );
}

// Вьюхи async (запросы к воркеру): renderSeq не даёт устаревшему рендеру лечь поверх нового.
let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  const node = await views[state.view]();
  if (seq === renderSeq) {
    clear($('#main')).append(node);
    renderHeader();
    node.onMount?.();
  }
}

/* ---------- старт ---------- */
document.documentElement.lang = LOCALE;
syncTheme();
new MutationObserver(syncTheme).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['style', 'class', 'data-theme'],
});
new MutationObserver(syncTheme).observe(document.head, { childList: true, subtree: true, characterData: true });
window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', syncTheme);
if (hasOrca) {
  window.orca.on?.('theme', syncTheme);
}

renderHeader();
render();
// При whenHidden: keep событий показа может не быть (pitfalls) — это страховка, основной рефреш по кнопке.
const issuesShown = () => state.view === 'issues' && iss.loaded && !document.hidden;
document.addEventListener('visibilitychange', () => issuesShown() && refreshAll());
window.addEventListener('focus', () => issuesShown() && Date.now() - iss.loadedAt > FOCUS_REFRESH_MS && refreshAll());
if (hasOrca) {
  // Подключения меняет и другая открытая панель (сайдбар ↔ таб) — воркер шлёт событие всем.
  // На списке смена активного сбрасывает фильтры (viewIssues → resetIssues) и перезагружает его.
  window.orca.plugin?.on?.(EV_CONNECTIONS_CHANGED, () => render());
  window.orca.plugin?.on?.(EV_ISSUES_CHANGED, (p) => {
    notif.unseen += Number(p?.fresh) || 0;
    notif.checkedAt = Number(p?.checkedAt) || notif.checkedAt;
    renderNotifyBar();
  });
  // Воркер локали не знает: уведомления отдаём на языке панели (ADR 0009).
  request(REQ.notifyLocale, { locale: LOCALE }).catch(() => {});
  // То же событие шлёт поллер ORC-8 с { fresh } — здесь только апдейты issues ({ ids }).
  window.orca.plugin?.on?.(
    EV_ISSUES_CHANGED,
    (p) => Array.isArray(p?.ids) && refreshChanged(p.ids.map(String), p.connectionId),
  );
  request(REQ.ping)
    .then((r) => {
      state.version = r?.version || null;
      renderHeader();
    })
    .catch((e) => toast(t('toast.workerNoReply', { error: errText(e) }), 'error'));
}
