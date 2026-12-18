import { t, tExists, fmtNumber } from '../i18n.js';
import { append, h, icon } from '../core/dom.js';
import { relTime } from '../core/format.js';
import { crumbRow } from './crumbs.js';
import { errCode, errText } from '../core/errors.js';
import { frameFile } from './frame-open.js';

// Intl would format a null date as the year 1970.
export const when = (iso, fmt = relTime) => (iso ? fmt(iso) : '—');

// A 404 in the card does not mean "check the URL/org" (the connection works): the issue was deleted, the event is past retention.
export const cardErrText = (e, notFoundKey) => (errCode(e) === 'sentry_not_found' ? t(notFoundKey) : errText(e));

// A known value gets a translation, an unknown one (a new Sentry status) is shown as is.
export const enumLabel = (group, v) => (v && tExists(`card.${group}.${v}`) ? t(`card.${group}.${v}`) : v || '');

// Collapsed sections live in the card store (ctx.stores.card.closed): they survive moving between events and issues.
const withKey = (closed, key, open) => {
  const has = closed.includes(key);
  return open ? (has ? closed.filter((k) => k !== key) : closed) : has ? closed : [...closed, key];
};

export function section(ctx, key, title, body, count) {
  const store = ctx.stores.card;
  const el = h(
    'details',
    { class: 'sec', open: !store.get().closed.includes(key) },
    h(
      'summary',
      null,
      icon('chevron', 12),
      h('span', { class: 'grow' }, title),
      count != null && h('span', { class: 'sec-count' }, fmtNumber(count)),
    ),
    h('div', { class: 'sec-body' }, body),
  );
  el.addEventListener('toggle', () => store.set((s) => ({ closed: withKey(s.closed, key, el.open) }), 'card/section'));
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

function frameRow(env, f, open) {
  const file = f.filename || f.absPath || f.module || '';
  const loc = f.lineNo == null ? '' : f.colNo == null ? String(f.lineNo) : `${f.lineNo}:${f.colNo}`;
  const head = [
    frameFile(env, f, file),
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

// A chain of system frames is one collapsed "N system frames" row; the frames are built on first expand.
function systemGroup(env, frames) {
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
            frames.map((f) => frameRow(env, f, false)),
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

function framesList(env, frames) {
  // No in-app frame at all — nothing to group, show them all (like Sentry).
  const grouped = frames.some((f) => f.inApp);
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length > 0) {
      out.push(systemGroup(env, run));
      run = [];
    }
  };
  for (const f of frames) {
    if (grouped && !f.inApp) {
      run.push(f);
      continue;
    }
    flush();
    out.push(frameRow(env, f, f.inApp));
  }
  flush();
  return h('div', { class: 'frames' }, out);
}

function stackBlock(env, title, value, unhandled, frames) {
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
    frames.length > 0 ? framesList(env, frames) : h('p', { class: 'dim' }, t('card.noFrames')),
  );
}

/** env: { ctx, connectionId } — the card store for sections, the connection for "open in editor". */
export function stackSection(env, ev) {
  const values = ev.exception?.values ?? [];
  const blocks = values.map((v) =>
    stackBlock(env, v.type || t('card.stacktrace'), v.value, v.mechanism?.handled === false, v.frames),
  );
  // No stack in the exception — the stack of the crashed/current thread (native, JVM).
  if (!values.some((v) => v.frames.length > 0)) {
    const th = (ev.threads?.values ?? []).find((x) => (x.crashed || x.current) && x.frames.length > 0);
    if (th) {
      const title = th.name || (th.id ? t('card.thread', { id: th.id }) : t('card.stacktrace'));
      blocks.push(stackBlock(env, title, null, false, th.frames));
    }
  }
  if (blocks.length === 0) {
    return null;
  }
  const order = ev.platform === 'python' ? t('card.oldestFirst') : t('card.newestFirst');
  return section(env.ctx, 'stack', t('card.stacktrace'), [h('p', { class: 'hint' }, order), blocks]);
}

export function tagsSection(env, ev) {
  if (!ev.tags?.length) {
    return null;
  }
  return section(
    env.ctx,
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

export function crumbsSection(env, ev) {
  const list = ev.breadcrumbs ?? [];
  if (list.length === 0) {
    return null;
  }
  const cut = ev.truncated?.breadcrumbs;
  const rows = list.slice().reverse().map(crumbRow);
  return section(
    env.ctx,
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

export function requestSection(env, ev) {
  const r = ev.request;
  if (!r || !(r.url || r.method)) {
    return null;
  }
  const data = r.data == null ? null : typeof r.data === 'string' ? r.data : JSON.stringify(r.data, null, 2);
  return section(env.ctx, 'request', t('card.request'), [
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

export function contextSection(env, ev) {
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
  return rows ? section(env.ctx, 'context', t('card.context'), rows) : null;
}
