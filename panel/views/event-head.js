import { t } from '../i18n.js';
import { h, icon } from '../core/dom.js';
import { absTime } from '../core/format.js';
import { openInSentry } from '../core/external.js';
import { toast } from '../core/overlays.js';
import { card, state } from '../core/state.js';
import { when } from './issue-sections.js';

// «.» и «..» encodeURIComponent не меняет, а в пути URL они — dot-segment: ссылка ушла бы на другой ресурс.
const seg = (v) => (v === '.' || v === '..' ? null : encodeURIComponent(v));

/**
 * Ссылки события для браузера (сессия пользователя; плагин по ним не ходит): json — сырой JSON события, web —
 * страница события. Сегменты кодируются; нет данных для ссылки (issue ещё не загружен) или сегмент — dot-segment — null.
 */
export function eventLinks(conn, { issueId, projectSlug, eventId }) {
  const base = typeof conn?.url === 'string' ? conn.url.replace(/\/+$/, '') : '';
  const org = conn?.org ? seg(conn.org) : null;
  const event = eventId ? seg(eventId) : null;
  if (!base || !org || !event) {
    return { json: null, web: null };
  }
  const project = projectSlug ? seg(projectSlug) : null;
  const issue = issueId ? seg(issueId) : null;
  return {
    json: project ? `${base}/api/0/projects/${org}/${project}/events/${event}/json/` : null,
    web: issue ? `${base}/organizations/${org}/issues/${issue}/events/${event}/` : null,
  };
}

// Sandboxed-фрейм может не дать navigator.clipboard — запасной путь через скрытый textarea и execCommand.
async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const prev = document.activeElement;
    const ta = h('textarea', { readOnly: true, style: { position: 'fixed', top: '-100px', opacity: '0' } });
    ta.value = text;
    document.body.append(ta);
    // execCommand копирует выделение сфокусированного элемента; фокус после — обратно, чтобы не сбить клавиатуру.
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      ta.remove();
      prev?.focus?.({ preventScroll: true });
    }
  }
}

function selectNode(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Полный ID — в отдельном выделяемом элементе вне кнопки (в кнопке текст не выделить, а в ней только 8 символов). */
export function revealEventId(head, eventId, { select = selectNode, create = h } = {}) {
  let el = head.querySelector('.event-head-full');
  if (!el) {
    el = create('span', { class: 'event-head-full mono' }, eventId);
    head.append(el);
  }
  select(el);
}

async function copyEventId(head, eventId) {
  if (await writeClipboard(eventId)) {
    toast(t('card.eventHeadCopied'));
    return;
  }
  revealEventId(head, eventId);
  toast(t('card.eventHeadCopyManual'), 'warn');
}

/** Шапка события: ID (клик копирует полный), время, «JSON» и «Событие в Sentry». Предполагает card.event. */
export function eventHead() {
  const ev = card.event;
  const eventId = ev?.eventID || '';
  const links = eventLinks(state.conn, {
    issueId: card.issueId,
    projectSlug: card.issue?.project?.slug,
    eventId,
  });
  const link = (url, label, title) =>
    h(
      'button',
      { class: 'event-head-btn', title, disabled: !url, onClick: () => openInSentry(url) },
      icon('external', 12),
      label,
    );
  return h(
    'div',
    { class: 'event-head' },
    eventId &&
      h(
        'button',
        {
          class: 'event-head-btn copy',
          title: t('card.eventHeadCopy', { id: eventId }),
          onClick: (e) => copyEventId(e.currentTarget.closest('.event-head'), eventId),
        },
        h('span', { class: 'mono' }, t('card.eventHeadId', { id: eventId.slice(0, 8) })),
      ),
    ev?.dateCreated &&
      h('span', { class: 'event-head-time', title: when(ev.dateCreated, absTime) }, when(ev.dateCreated)),
    h('span', { class: 'grow' }),
    link(links.json, t('card.eventHeadJson'), t('card.eventHeadJsonTitle')),
    link(links.web, t('card.eventHeadOpen'), t('card.eventHeadOpenTitle')),
  );
}
