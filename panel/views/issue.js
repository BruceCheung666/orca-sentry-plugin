import { t } from '../i18n.js';
import { Component } from '../../kit/panel/component.js';
import { $, h, icon } from '../core/dom.js';
import { absTime, fmtCount } from '../core/format.js';
import { cardRefreshKeys, keys } from '../core/queries.js';
import { card, iss, pickConn, state } from '../core/state.js';
import { errText } from '../core/errors.js';
import { openInSentry } from '../core/external.js';
import { route, router } from '../core/router.js';
import { CardActions } from './actions.js';
import { eventHead } from './event-head.js';
import { IssueGraph } from './issue-graph.js';
import {
  cardErrText,
  contextSection,
  crumbsSection,
  enumLabel,
  kvRows,
  requestSection,
  stackSection,
  tagsSection,
  when,
} from './issue-sections.js';
import { issuesMessage, viewIssues } from './issues.js';
import { TagDist } from './tag-dist.js';

// Открыть карточку из списка (строка списка и таб): подключение и позицию списка запоминает мост card (core/state.js).
export function openIssue(id) {
  card.listScroll = $('#main').scrollTop;
  card.connId = iss.connId;
  router.go(route('issue', { id, event: 'latest' }));
}

function backToList(ctx) {
  state.backScroll = card.listScroll;
  ctx.router.back();
}

/** Содержимое панели «Назад / shortId / Открыть в Sentry»; it — issue, пока её нет, только «Назад». */
function barNodes(ctx, it) {
  const open = () => openInSentry(it?.permalink);
  return [
    h('button', { class: 'btn sm', onClick: () => backToList(ctx) }, icon('back', 13), t('card.back')),
    h('span', { class: 'grow ellipsis mono dim' }, it?.shortId || ''),
    it &&
      h(
        'button',
        { class: 'btn sm', title: t('common.openInSentry'), onClick: open },
        icon('external', 13),
        t('common.openInSentry'),
      ),
  ];
}

function cardHead(it) {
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
    h('div', { class: 'slot-root card-actions-slot' }),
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

function eventNav(ev, busy, pick) {
  const btn = (name, label, eventId) =>
    h(
      'button',
      {
        class: 'icon-btn',
        title: label,
        'aria-label': label,
        disabled: busy || !eventId,
        onClick: () => pick(eventId),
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
    h('span', { class: 'grow' }),
    busy && h('span', { class: 'busy', role: 'status', title: t('card.loadingEvent') }, icon('refresh', 13)),
  );
}

// Перерисовка нужна, только когда изменилось то, что видно: query-core уведомляет и о смене служебных полей.
const sameResult = (a, b, fields) => a && fields.every((f) => a[f] === b[f]);

/**
 * Карточка issue (ADR 0014 п. 11): запросы — issue и событие (keys.*), график и теги — дочерние компоненты.
 * props: { connectionId, issueId, eventId, conn } — подключение проверила viewIssue (pickConn), conn — для ссылок.
 */
export class IssueCard extends Component {
  render() {
    return h(
      'div',
      { class: 'view card-view' },
      h('div', { class: 'card-bar' }),
      h('div', { class: 'card-head-slot' }),
      h('div', { class: 'graph-slot' }),
      h('div', { class: 'tagdist-slot' }),
      h('div', { class: 'card-event-slot' }),
    );
  }

  mounted() {
    const { connectionId, issueId, eventId } = this.props;
    this.slot.scrollTop = 0;
    this.publishRefresh(cardRefreshKeys(connectionId, issueId));
    // Слушатели query не зовутся синхронно: начальное состояние — handle.result (draw* ниже).
    this.issue = this.query({ key: keys.issue(connectionId, issueId) }, () => this.onIssue());
    this.event = this.query({ key: keys.event(connectionId, issueId, eventId), keepPrevious: true }, () =>
      this.onEvent(),
    );
    // Ошибка самой issue уже на экране — вторую строку про график и теги не показываем.
    const failed = () => this.issue.result.status === 'error';
    this.graph = this.child(
      IssueGraph,
      {
        connectionId,
        issueId,
        period: iss.filters.statsPeriod,
        category: this.ctx.query.get(keys.issue(connectionId, issueId))?.category,
        failed,
      },
      this.$('.graph-slot'),
    );
    this.tags = this.child(TagDist, { connectionId, issueId, failed }, this.$('.tagdist-slot'));
    this.drawIssue();
    this.drawEvent();
  }

  /** Кнопка шапки крутится и обновляет по ключам слота; при destroy ключи снимаются (шапка не знает экранов). */
  publishRefresh(prefixes) {
    const ui = this.ctx.stores.ui;
    const put = (v) => ui.set((s) => ({ refreshKeys: { ...s.refreshKeys, [this.slotName]: v } }), 'screen/refresh');
    put(prefixes);
    this.track(() => put([]));
  }

  onIssue() {
    const r = this.issue.result;
    if (!sameResult(this.shownIssue, r, ['data', 'status', 'error'])) {
      this.drawIssue();
    }
  }

  onEvent() {
    const r = this.event.result;
    if (!sameResult(this.shownEvent, r, ['data', 'status', 'error', 'fetching'])) {
      this.drawEvent();
    }
  }

  drawIssue() {
    const r = this.issue.result;
    this.shownIssue = r;
    this.fill('.card-bar', ...barNodes(this.ctx, r.data));
    if (r.data) {
      this.fill('.card-head-slot', cardHead(r.data));
      this.child(CardActions, { issue: r.data, connectionId: this.props.connectionId }, this.$('.card-actions-slot'));
    } else if (r.error) {
      const retry = h(
        'button',
        { class: 'btn', onClick: () => this.issue.refetch() },
        icon('refresh'),
        t('common.retry'),
      );
      this.fill(
        '.card-head-slot',
        issuesMessage('alert', t('card.issueFailed'), cardErrText(r.error, 'card.issueNotFound'), retry),
      );
    } else {
      this.fill('.card-head-slot', h('div', { class: 'card-skel', 'aria-hidden': 'true' }));
    }
    // Ссылки шапки события зависят от project.slug issue, а он может прийти позже события.
    const ev = this.event?.result.data;
    if (ev && this.$('.event-head')) {
      this.$('.event-head').replaceWith(this.eventHead(ev));
    }
    this.graph?.setCategory(r.data?.category);
    this.graph?.draw();
    this.tags?.draw();
  }

  eventHead(ev) {
    const { conn, issueId } = this.props;
    return eventHead({
      ctx: this.ctx,
      conn,
      issueId,
      projectSlug: this.issue.result.data?.project?.slug,
      event: ev,
    });
  }

  drawEvent() {
    const r = this.event.result;
    this.shownEvent = r;
    const parts = [eventNav(r.data, r.fetching, (eventId) => this.pickEvent(eventId))];
    if (r.status === 'error') {
      const retry = h(
        'button',
        { class: 'btn', onClick: () => this.event.refetch() },
        icon('refresh'),
        t('common.retry'),
      );
      parts.push(issuesMessage('alert', t('card.eventFailed'), cardErrText(r.error, 'card.eventNotFound'), retry));
    } else if (r.data === undefined) {
      parts.push(h('div', { class: 'card-skel tall', 'aria-hidden': 'true' }));
    } else {
      const ev = r.data;
      const env = { ctx: this.ctx, connectionId: this.props.connectionId };
      parts.push(
        this.eventHead(ev),
        ev.truncated?.size && h('p', { class: 'hint trimmed' }, t('card.eventTrimmed')),
        ev.message && ev.message !== ev.title && h('pre', { class: 'event-message' }, ev.message),
        stackSection(env, ev),
        crumbsSection(env, ev),
        tagsSection(env, ev),
        requestSection(env, ev),
        contextSection(env, ev),
      );
    }
    this.fill('.card-event-slot', h('div', { class: `card-event${r.fetching && r.data ? ' loading' : ''}` }, parts));
  }

  /** Другое событие той же issue: ключ запроса меняется, предыдущее остаётся на экране до ответа. */
  pickEvent(eventId) {
    const { connectionId, issueId } = this.props;
    this.ctx.router.update({ event: eventId });
    this.event.setKey(keys.event(connectionId, issueId, eventId));
    this.drawEvent();
  }
}

/**
 * Экран маршрута issue (SCREENS.issue): проверяет подключение и отдаёт описание карточки { Cls, props } — монтирует её
 * раскладка в main (shell.js showMain). data — connections.list, если раскладка его уже читала (таб).
 */
export async function viewIssue(ctx, data) {
  try {
    data ??= await ctx.query.fetch(keys.connections(), { staleTime: 0 });
  } catch (e) {
    return h(
      'div',
      { class: 'view' },
      h('div', { class: 'card-bar' }, barNodes(ctx)),
      issuesMessage('alert', t('connections.loadFailed'), errText(e)),
    );
  }
  const conn = pickConn(data);
  const { id, event } = ctx.router.current.params;
  // Подключение сменили или удалили, пока открыта карточка, — её issue из другой org: назад к списку.
  if (!conn || conn.id !== card.connId || !id) {
    ctx.router.replace('issues');
    return viewIssues();
  }
  state.conn = conn;
  return { Cls: IssueCard, props: { connectionId: conn.id, issueId: id, eventId: event || 'latest', conn } };
}
