import { t } from '../i18n.js';
import { Component } from '../../kit/panel/component.js';
import { h, icon } from '../core/dom.js';
import { openInSentry } from '../core/external.js';
import { absTime, fmtCount, relTime, sparkline } from '../core/format.js';
import { issueMenu } from './actions.js';
import { enumLabel } from './issue-sections.js';

const LEVELS = ['fatal', 'error', 'warning', 'info', 'debug'];

/**
 * List row. props: { item, onPick } — item is not mutated: a changed issue arrives as a new object, and the list
 * replaces the whole row (new identity — new component, ADR 0014 item 2). The row takes the selection (`.selected`) from the `list` store.
 */
export class IssueRow extends Component {
  render() {
    const { item: it, onPick } = this.props;
    const level = LEVELS.includes(it.level) ? it.level : 'other';
    const open = (e) => {
      e.stopPropagation();
      openInSentry(it.permalink);
    };
    const assignee = it.assignedTo?.name;
    // A resolved/archived row stays until the next list refresh — struck through, with its status (ORC-7).
    const closed = it.status && it.status !== 'unresolved';
    const selected = this.ctx.stores.list.get().selectedId === it.id;
    return h(
      'div',
      {
        class: `issue lvl-${level}${selected ? ' selected' : ''}${it.hasSeen ? '' : ' unseen'}${closed ? ' closed' : ''}`,
        role: 'button',
        tabindex: '0',
        'data-id': it.id,
        onClick: () => onPick(it.id),
        onContextmenu: (e) => {
          e.preventDefault();
          issueMenu(this.ctx, { x: e.clientX, y: e.clientY }, it, { skip: true });
        },
        onKeydown: (e) => {
          if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
            e.preventDefault();
            onPick(it.id);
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
          // Shown by the list through the `.linked` class of the row wrapper (links live in their own query, not in the row).
          h('span', { class: 'badge linked-badge', title: t('links.badgeTitle') }, icon('link', 10), t('links.badge')),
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
            issueMenu(this.ctx, e.currentTarget, it, { skip: true });
          },
        },
        icon('more', 13),
      ),
    );
  }

  mounted() {
    const id = this.props.item.id;
    this.watch(
      this.ctx.stores.list,
      (s) => s.selectedId === id,
      (on) => this.root.classList.toggle('selected', on),
    );
  }
}
