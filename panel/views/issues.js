import { t } from '../i18n.js';
import { $, append, clear, h, icon } from '../core/dom.js';
import { absTime, fmtCount, relTime, sparkline } from '../core/format.js';
import { toast } from '../core/overlays.js';
import { iss, notif, pickConn, resetIssues, state } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { errCode, errText } from '../core/errors.js';
import { openInSentry } from '../core/external.js';
import { router } from '../core/router.js';
import { issueMenu } from './actions.js';
import { viewConnections } from './connections.js';
import { enumLabel } from './issue-sections.js';
import { openIssue } from './issue.js';
import { notifyBar, renderNotifyBar } from './notify-bar.js';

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

const SEARCH_DEBOUNCE_MS = 300;

// focus приходит на каждый возврат в панель из другого окна — не дёргать Sentry чаще.
export const FOCUS_REFRESH_MS = 15000;

export const LIST_TIMEOUT_MS = 20000;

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

export function refreshAll() {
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
  // Кнопка в шапке карточки крутится по её ui.refreshKeys: фоновый рефреш списка её не трогает.
  if (router.current.name === 'issues') {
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

function selectIssue(id) {
  state.selectedId = id;
  for (const row of document.querySelectorAll('.issue')) {
    row.classList.toggle('selected', row.dataset.id === id);
  }
  openIssue(id);
}

export function issueRow(it) {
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

export function issuesMessage(iconName, title, text, ...extra) {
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
  // Системная стрелка select съедает правый отступ (правый отступ больше левого) — своя стрелка поверх, appearance: none.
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
    return h('span', { class: 'filter-wrap' }, el, icon('chevron', 12));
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

export async function viewIssues() {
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
        h('button', { class: 'btn', onClick: () => router.render() }, icon('refresh'), t('common.retry')),
      ),
    );
  }
  const conn = pickConn(data);
  if (!conn) {
    router.replace('connections');
    return viewConnections(data);
  }
  state.conn = conn;
  if (iss.connId !== conn.id) {
    resetIssues(conn.id);
  }
  // Возврат из карточки: список, «Ещё»-страницы и позиция — как были; перезагрузка урезала бы их до первой страницы.
  const scroll = state.backScroll;
  state.backScroll = null;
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
