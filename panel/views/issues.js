import { t } from '../i18n.js';
import { Component } from '../../kit/panel/component.js';
import { clear, h, icon } from '../core/dom.js';
import { errCode, errText } from '../core/errors.js';
import { CONNECTIONS_OPTS, keys, listCursor, listItems, listState, notifyState } from '../core/queries.js';
import { settleConn } from '../core/conn.js';
import { route } from '../core/router.js';
import { viewConnections } from './connections.js';
import { IssueRow } from './issue-row.js';
import { NotifyBar } from './notify-bar.js';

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

const SEARCH_DEBOUNCE_MS = 300;

// Фокус окна и показ панели приходят на каждый возврат — не дёргать Sentry чаще (ADR 0014 п. 5: staleTime списка).
const FOCUS_REFRESH_MS = 15000;

// Справочники проектов и окружений воркер и так кеширует на 60 с (LOOKUP_TTL_MS).
const LOOKUPS_STALE_MS = 60000;

// Уход в карточку и «Назад» не должны терять «Ещё»-страницы и позицию: список живёт в кеше дольше умолчания query-core.
const LIST_GC_MS = 60 * 60 * 1000;

// Выбранное значение, которого (ещё) нет в справочнике, остаётся опцией — фильтр не сбрасывается молча.
const withCurrent = (opts, value) => (value && !opts.some(([v]) => v === value) ? [...opts, [value, value]] : opts);

const projectOptions = (data, current) =>
  withCurrent(
    [['', t('issues.allProjects')], ...(Array.isArray(data) ? data : []).map((p) => [p.id, p.slug || p.name])],
    current,
  );

const environmentOptions = (data, current) =>
  withCurrent(
    [['', t('issues.allEnvironments')], ...(Array.isArray(data) ? data : []).map((e) => [e.name, e.name])],
    current,
  );

function fillSelect(el, options, error) {
  const value = el.value;
  clear(el).append(...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
  el.title = error ? t('issues.lookupFailed', { error: errText(error) }) : el.getAttribute('aria-label');
}

// Перерисовка нужна, только когда изменилось то, что видно: query-core уведомляет и о смене служебных полей.
const resultChanged = (a, b) => !a || ['data', 'status', 'error', 'updatedAt'].some((f) => a[f] !== b[f]);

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

/** Кнопка шапки обновляет и крутится по ключам слота экрана; при destroy ключи снимаются (шапка не знает экранов). */
export function publishRefresh(view, prefixes) {
  const ui = view.ctx.stores.ui;
  const put = (v) => ui.set((s) => ({ refreshKeys: { ...s.refreshKeys, [view.slotName]: v } }), 'screen/refresh');
  put(prefixes);
  view.track(() => put([]));
}

/** Из списка в карточку: подключение, с которым она открыта, запоминает store `card` (в маршруте его нет). */
export function openIssue(ctx, connectionId, id) {
  ctx.stores.card.set({ connectionId }, 'card/open');
  ctx.router.go(route('issue', { id, event: 'latest' }));
}

/**
 * Список issues (ADR 0014 п. 13.3): панель фильтров и строки (IssueRow); страницы — observeInfinite под ключом
 * keys.issues(подключение, фильтры). Смена фильтров — setKey: прежний список остаётся до ответа, устаревший ответ ложится в
 * кеш своего ключа. props: { connectionId }. Фильтры, выбор и прокрутка живут в store `list` и переживают уход в карточку.
 */
export class IssueList extends Component {
  constructor(ctx, props) {
    super(ctx, props);
    // Другое подключение — другая org: фильтры, выбор, прокрутка и счётчик «N new» прежнего не переносятся.
    if (ctx.stores.list.get().connectionId !== props.connectionId) {
      ctx.stores.list.set({ ...listState(), connectionId: props.connectionId }, 'list/reset');
      ctx.stores.notify.set(notifyState(), 'notify/reset');
    }
  }

  render() {
    const f = this.ctx.stores.list.get().filters;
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
      clearTimeout(this.searchTimer);
      const q = search.value.trim();
      if (q !== this.ctx.stores.list.get().filters.query) {
        this.setFilter('query', q);
      }
    };
    search.addEventListener('input', () => {
      clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(apply, SEARCH_DEBOUNCE_MS);
    });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        apply();
      }
    });
    this.selects = {};
    // Системная стрелка select съедает правый отступ (правый отступ больше левого) — своя стрелка поверх, appearance: none.
    const select = (key, options, label) => {
      const el = h(
        'select',
        {
          id: `f-${key}`,
          class: 'filter',
          title: label,
          'aria-label': label,
          onChange: () => this.setFilter(key, el.value),
        },
        options.map(([v, l]) => h('option', { value: v, selected: v === f[key] }, l)),
      );
      this.selects[key] = el;
      return h('span', { class: 'filter-wrap' }, el, icon('chevron', 12));
    };
    this.moreBtn = h(
      'button',
      { class: 'btn sm', type: 'button', onClick: () => this.loadMore() },
      t('issues.loadMore'),
    );
    this.more = h('div', { class: 'more-row' }, this.moreBtn);
    return h(
      'div',
      { class: 'view issues-view' },
      h(
        'div',
        { class: 'toolbar' },
        h('label', { class: 'search' }, icon('search', 13), search),
        h(
          'div',
          { class: 'filters' },
          select('project', projectOptions([], f.project), t('issues.project')),
          select('environment', environmentOptions([], f.environment), t('issues.environment')),
          select('statsPeriod', PERIODS, t('issues.period')),
          select('sort', SORTS, t('issues.sort')),
        ),
        h('div', { class: 'slot-root notify-slot' }),
      ),
      h('div', { class: 'issue-list' }),
    );
  }

  mounted() {
    const { connectionId } = this.props;
    const list = this.ctx.stores.list;
    this.listEl = this.$('.issue-list');
    this.rows = new Map(); // id → { wrap, item, row }: строка пересоздаётся, только когда её issue заменена в кеше
    this.shown = null;
    this.loadingMore = false;
    this.moreGen = 0;
    this.toasted = null;
    this.pendingScroll = list.get().scroll;
    this.track(() => clearTimeout(this.searchTimer));
    this.track(() => list.set({ scroll: this.slot.scrollTop }, 'list/scroll'));
    publishRefresh(this, [keys.issuesOf(connectionId)]);
    // Слушатели query не зовутся синхронно: начальное состояние — handle.result (draw* ниже).
    this.issues = this.infinite(
      {
        key: keys.issues(connectionId, list.get().filters),
        cursorField: 'cursor',
        next: listCursor,
        refetchOnFocus: true,
        staleTime: FOCUS_REFRESH_MS,
        gcTime: LIST_GC_MS,
        keepPrevious: true,
      },
      () => this.onIssues(),
    );
    this.clearedAt = this.issues.result.updatedAt;
    this.projects = this.query({ key: keys.projects(connectionId), staleTime: LOOKUPS_STALE_MS }, () =>
      this.drawLookups(),
    );
    this.environments = this.query({ key: keys.environments(connectionId), staleTime: LOOKUPS_STALE_MS }, () =>
      this.drawLookups(),
    );
    this.watch(
      list,
      (s) => s.filters,
      (filters) => this.onFilters(filters),
    );
    this.child(NotifyBar, { connectionId }, this.$('.notify-slot'));
    this.draw();
    this.drawLookups();
  }

  setFilter(key, value) {
    this.ctx.stores.list.set(
      (s) => (s.filters[key] === value ? {} : { filters: { ...s.filters, [key]: value } }),
      'list/filters',
    );
  }

  onFilters(filters) {
    // «Ещё» от прежнего ключа не доклеивается: его ответ ляжет в кеш прежнего ключа.
    this.moreGen++;
    this.loadingMore = false;
    this.drawMore();
    this.issues.setKey(keys.issues(this.props.connectionId, filters));
  }

  onIssues() {
    if (resultChanged(this.shown, this.issues.result)) {
      this.draw();
    }
  }

  draw() {
    const r = this.issues.result;
    this.shown = r;
    if (r.data === undefined) {
      this.dropRows();
      clear(this.listEl);
      this.listEl.append(...(r.error ? [this.failedView(r.error)] : this.skeleton()));
      return;
    }
    const items = listItems(r.data);
    if (r.error) {
      // Ошибка повторного запроса или «Ещё» при данных: список остаётся, сверху тост (один на ошибку).
      if (r.error !== this.toasted) {
        this.toasted = r.error;
        this.ctx.overlays.toast(errText(r.error), 'error');
      }
    } else if (r.status === 'success' && r.updatedAt > this.clearedAt) {
      // Свежая загрузка списка — «N new» учтены (поллер считает от прошлой проверки).
      this.clearedAt = r.updatedAt;
      this.ctx.stores.notify.set({ unseen: 0 }, 'notify/seen');
    }
    if (items.length === 0) {
      this.dropRows();
      clear(this.listEl).append(issuesMessage('check', t('issues.empty'), t('issues.emptyHint')));
      return;
    }
    this.syncRows(items);
    this.drawMore();
    if (this.pendingScroll != null) {
      this.slot.scrollTop = this.pendingScroll;
      this.pendingScroll = null;
    }
  }

  skeleton() {
    return Array.from({ length: 6 }, () => h('div', { class: 'issue-skel', 'aria-hidden': 'true' }));
  }

  failedView(e) {
    const denied = e?.status === 403 || errCode(e) === 'sentry_forbidden';
    return issuesMessage(
      'alert',
      t('issues.loadFailed'),
      errText(e),
      denied && h('p', { class: 'hint' }, t('issues.scopesHint')),
      h('button', { class: 'btn', onClick: () => this.issues.refetch() }, icon('refresh'), t('common.retry')),
    );
  }

  dropRows() {
    for (const { row } of this.rows.values()) {
      row.destroy();
    }
    this.rows.clear();
  }

  /** Строки по порядку данных; та же issue (identity из кеша) — тот же узел, изменённая — новая строка на месте старой. */
  syncRows(items) {
    const next = new Map();
    for (const it of items) {
      const e = this.rows.get(it.id) ?? { wrap: h('div', { class: 'slot-root' }) };
      if (e.item !== it) {
        e.row?.destroy();
        e.item = it;
        e.row = this.child(IssueRow, { item: it, onPick: (id) => this.pick(id) }, e.wrap);
      }
      next.set(it.id, e);
    }
    for (const [id, e] of this.rows) {
      if (!next.has(id)) {
        e.row.destroy();
        e.wrap.remove();
      }
    }
    this.rows = next;
    const want = [...[...next.values()].map((e) => e.wrap), ...(this.issues.hasNext ? [this.more] : [])];
    const have = [...this.listEl.childNodes];
    // Перестановка узлов сбрасывает фокус внутри строк — только когда состав или порядок действительно изменились.
    if (want.length !== have.length || want.some((n, i) => n !== have[i])) {
      this.listEl.replaceChildren(...want);
    }
  }

  drawMore() {
    this.moreBtn.disabled = this.loadingMore;
    this.moreBtn.replaceChildren(t(this.loadingMore ? 'issues.loadingMore' : 'issues.loadMore'));
  }

  async loadMore() {
    if (this.loadingMore || !this.issues.hasNext) {
      return;
    }
    const gen = this.moreGen;
    this.loadingMore = true;
    this.drawMore();
    try {
      // Ошибку страницы показывает draw (тост при данных): fetchNext её не бросает.
      await this.issues.fetchNext();
    } finally {
      if (gen === this.moreGen && !this.destroyed) {
        this.loadingMore = false;
        this.drawMore();
      }
    }
  }

  drawLookups() {
    const { filters } = this.ctx.stores.list.get();
    const failed = [this.projects, this.environments].find((q) => q.result.error)?.result.error;
    fillSelect(this.selects.project, projectOptions(this.projects.result.data, filters.project), failed);
    fillSelect(
      this.selects.environment,
      environmentOptions(this.environments.result.data, filters.environment),
      failed,
    );
  }

  pick(id) {
    this.ctx.stores.list.set({ selectedId: id, scroll: this.slot.scrollTop }, 'list/select');
    openIssue(this.ctx, this.props.connectionId, id);
  }
}

/**
 * Экран маршрута issues (SCREENS.issues): проверяет подключение и отдаёт описание списка { Cls, props } — монтирует его
 * раскладка в main (shell.js showMain). data — connections.list, если раскладка его уже читала.
 */
export async function viewIssues(ctx, data) {
  try {
    data ??= await ctx.query.fetch(keys.connections(), CONNECTIONS_OPTS);
  } catch (e) {
    return h(
      'div',
      { class: 'view' },
      issuesMessage(
        'alert',
        t('connections.loadFailed'),
        errText(e),
        h('button', { class: 'btn', onClick: () => ctx.router.render() }, icon('refresh'), t('common.retry')),
      ),
    );
  }
  const conn = settleConn(ctx, data);
  if (!conn) {
    ctx.router.replace('connections');
    return viewConnections(ctx, data);
  }
  return { Cls: IssueList, props: { connectionId: conn.id } };
}
