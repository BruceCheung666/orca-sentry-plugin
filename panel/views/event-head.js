import { t } from '../i18n.js';
import { h, icon } from '../core/dom.js';
import { absTime } from '../core/format.js';
import { openInSentry } from '../core/external.js';
import { when } from './issue-sections.js';

// encodeURIComponent leaves "." and ".." unchanged, and in a URL path they are dot-segments: the link would go to another resource.
const seg = (v) => (v === '.' || v === '..' ? null : encodeURIComponent(v));

/**
 * Event links for the browser (the user's session; the plugin does not fetch them): json — the raw event JSON, web —
 * the event page. Segments are encoded; no data for the link (issue not loaded yet) or a segment is a dot-segment — null.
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

// A sandboxed frame may deny navigator.clipboard — fallback through a hidden textarea and execCommand.
async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const prev = document.activeElement;
    const ta = h('textarea', { readOnly: true, style: { position: 'fixed', top: '-100px', opacity: '0' } });
    ta.value = text;
    document.body.append(ta);
    // execCommand copies the selection of the focused element; focus goes back afterwards so keyboard navigation is not disturbed.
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

/** The full ID is in a separate selectable element outside the button (text in a button cannot be selected, and it shows only 8 characters). */
export function revealEventId(head, eventId, { select = selectNode, create = h } = {}) {
  let el = head.querySelector('.event-head-full');
  if (!el) {
    el = create('span', { class: 'event-head-full mono' }, eventId);
    head.append(el);
  }
  select(el);
}

async function copyEventId(toast, head, eventId) {
  if (await writeClipboard(eventId)) {
    toast(t('card.eventHeadCopied'));
    return;
  }
  revealEventId(head, eventId);
  toast(t('card.eventHeadCopyManual'), 'warn');
}

/**
 * Event header: ID (a click copies the full one), time, "JSON" and "Event in Sentry".
 * o: { ctx, conn, issueId, projectSlug, event } — projectSlug comes with the issue, which may arrive later than the event.
 */
export function eventHead({ ctx, conn, issueId, projectSlug, event: ev }) {
  const eventId = ev?.eventID || '';
  const links = eventLinks(conn, { issueId, projectSlug, eventId });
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
          onClick: (e) => copyEventId(ctx.overlays.toast, e.currentTarget.closest('.event-head'), eventId),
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
