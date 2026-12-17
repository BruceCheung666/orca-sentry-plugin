import { t } from '../i18n.js';
import { $, clear, h, icon } from '../core/dom.js';
import { absTime, fmtCount } from '../core/format.js';
import { card, iss, pickConn, state } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { errText } from '../core/errors.js';
import { openInSentry } from '../core/external.js';
import { route, router } from '../core/router.js';
import { cardActions } from './actions.js';
import { eventHead } from './event-head.js';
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
import { graphSlot, loadGraph, renderGraph } from './issue-graph.js';
import { loadTagDist, renderTagDist, tagDistSlot } from './tag-dist.js';

// Событие приходит урезанным воркером (worker/trim-event.mjs) — до 900 KiB, разбор может занять время.
export const CARD_TIMEOUT_MS = 40000;

export function openIssue(id) {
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
  router.go(route('issue', { id, event: 'latest' }));
}

function backToList() {
  state.backScroll = card.listScroll;
  card.issueSeq++;
  card.eventSeq++;
  Object.assign(card, { issueLoading: false, eventLoading: false });
  router.back();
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
  router.update({ event: eventId });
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

export function reloadCard() {
  loadCardIssue();
  loadGraph();
  loadTagDist();
  loadCardEvent(router.current.params.event || 'latest');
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
    h('span', { class: 'grow' }),
    busy && h('span', { class: 'busy', role: 'status', title: t('card.loadingEvent') }, icon('refresh', 13)),
  );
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
          { class: 'btn', onClick: () => loadCardEvent(router.current.params.event || 'latest') },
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
      eventHead(),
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

export function renderCardHead() {
  const el = $('.card-head-slot');
  if (el) {
    clear(el).append(cardHead());
    renderCardBar();
    // Ссылки шапки события зависят от project.slug issue, а он может прийти позже события.
    $('.event-head')?.replaceWith(eventHead());
    renderGraph();
    renderTagDist();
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

export async function viewIssue() {
  let data;
  try {
    data = await request(REQ.connectionsList);
  } catch (e) {
    return h('div', { class: 'view' }, cardBar(), issuesMessage('alert', t('connections.loadFailed'), errText(e)));
  }
  const conn = pickConn(data);
  // Подключение сменили или удалили, пока открыта карточка, — её issue из другой org: назад к списку.
  if (!conn || conn.id !== card.connId || !router.current.params.id) {
    router.replace('issues');
    return viewIssues();
  }
  state.conn = conn;
  const fresh = card.issueId === router.current.params.id && (card.issue || card.issueError);
  const node = h(
    'div',
    { class: 'view card-view' },
    cardBar(),
    h('div', { class: 'card-head-slot' }, cardHead()),
    graphSlot(),
    tagDistSlot(),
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
