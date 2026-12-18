import { t } from '../i18n.js';
import { Component } from '../../kit/panel/component.js';
import { h, icon } from '../core/dom.js';
import { absTime, fmtCount } from '../core/format.js';
import { CONNECTIONS_OPTS, cardRefreshKeys, keys } from '../core/queries.js';
import { settleConn } from '../core/conn.js';
import { errText } from '../core/errors.js';
import { openInSentry } from '../core/external.js';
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
import { Notice, issuesMessage } from './notice.js';
import { publishRefresh, viewIssues } from './issues.js';
import { TagDist } from './tag-dist.js';

/** Contents of the "Back / shortId / Open in Sentry" bar; it — the issue, while it is missing, only "Back". */
function barNodes(ctx, it) {
  const open = () => openInSentry(it?.permalink);
  return [
    h('button', { class: 'btn sm', onClick: () => ctx.router.back() }, icon('back', 13), t('card.back')),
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
  // latest/oldest are unavailable when there are no neighbours that way: this is already the extreme event.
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

// A re-render is only needed when something visible changed: query-core also notifies about changes of service fields.
const sameResult = (a, b, fields) => a && fields.every((f) => a[f] === b[f]);

/**
 * Issue card (ADR 0014 item 11): the queries are the issue and the event (keys.*), the graph and tags are child components.
 * props: { connectionId, issueId, eventId, conn } — viewIssue (pickConn) has checked the connection, conn is for links.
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
    publishRefresh(this, cardRefreshKeys(connectionId, issueId));
    // Query listeners are not called synchronously: the initial state is handle.result (draw* below).
    this.issue = this.query({ key: keys.issue(connectionId, issueId) }, () => this.onIssue());
    this.event = this.query({ key: keys.event(connectionId, issueId, eventId), keepPrevious: true }, () =>
      this.onEvent(),
    );
    // The issue's own error is already on screen — no second error line for the graph and tags.
    const failed = () => this.issue.result.status === 'error';
    this.graph = this.child(
      IssueGraph,
      {
        connectionId,
        issueId,
        period: this.ctx.stores.list.get().filters.statsPeriod,
        category: this.ctx.query.get(keys.issue(connectionId, issueId))?.category,
        failed,
      },
      this.$('.graph-slot'),
    );
    this.tags = this.child(TagDist, { connectionId, issueId, failed }, this.$('.tagdist-slot'));
    this.drawIssue();
    this.drawEvent();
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
    // The event header links depend on the issue's project.slug, which may arrive later than the event.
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

  /** Another event of the same issue: the query key changes, the previous one stays on screen until the response. */
  pickEvent(eventId) {
    const { connectionId, issueId } = this.props;
    this.ctx.router.update({ event: eventId });
    this.event.setKey(keys.event(connectionId, issueId, eventId));
    this.drawEvent();
  }
}

/**
 * The issue route screen (SCREENS.issue): checks the connection and returns the card description { Cls, props } — the layout
 * mounts it in main (shell.js showMain). data — connections.list, if the layout has already read it (tab).
 */
export async function viewIssue(ctx, data) {
  try {
    data ??= await ctx.query.fetch(keys.connections(), CONNECTIONS_OPTS);
  } catch (e) {
    return {
      Cls: Notice,
      props: { title: t('connections.loadFailed'), text: errText(e), bar: () => barNodes(ctx) },
    };
  }
  const conn = settleConn(ctx, data);
  const { id, event } = ctx.router.current.params;
  // The connection was changed or deleted while the card was open — its issue is from another org: back to the list.
  if (!conn || conn.id !== ctx.stores.card.get().connectionId || !id) {
    ctx.router.replace('issues');
    return viewIssues(ctx, data);
  }
  return { Cls: IssueCard, props: { connectionId: conn.id, issueId: id, eventId: event || 'latest', conn } };
}
