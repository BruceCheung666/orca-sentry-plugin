import { LOCALE, t, tExists, fmtDate, fmtNumber } from '../i18n.js';
import { append, h, icon } from '../core/dom.js';
import { relTime } from '../core/format.js';
import { card } from '../core/state.js';
import { errCode, errText } from '../core/errors.js';
import { frameFile } from './frame-open.js';

const CRUMB_LEVELS = ['fatal', 'error', 'warning', 'info', 'debug'];

// null-дату Intl отформатировал бы как 1970 год.
export const when = (iso, fmt = relTime) => (iso ? fmt(iso) : '—');

// 404 в карточке — не «проверьте URL/org» (подключение рабочее): issue удалена, событие вне срока хранения.
export const cardErrText = (e, notFoundKey) => (errCode(e) === 'sentry_not_found' ? t(notFoundKey) : errText(e));

// Известное значение — перевод, неизвестное (новый статус Sentry) — как есть.
export const enumLabel = (group, v) => (v && tExists(`card.${group}.${v}`) ? t(`card.${group}.${v}`) : v || '');

export function section(key, title, body, count) {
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

export function kvRows(rows) {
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

function frameRow(f, open) {
  const file = f.filename || f.absPath || f.module || '';
  const loc = f.lineNo == null ? '' : f.colNo == null ? String(f.lineNo) : `${f.lineNo}:${f.colNo}`;
  const head = [
    frameFile(f, file),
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

export function stackSection(ev) {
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

export function tagsSection(ev) {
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

export function crumbsSection(ev) {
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

export function requestSection(ev) {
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

export function contextSection(ev) {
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
