import { t } from '../i18n.js';
import { Component } from '../../kit/panel/component.js';
import { h, icon } from '../core/dom.js';
import { openInSentry } from '../core/external.js';
import { absTime, fmtCount, relTime, sparkline } from '../core/format.js';
import { issueMenu } from './actions.js';
import { enumLabel } from './issue-sections.js';

const LEVELS = ['fatal', 'error', 'warning', 'info', 'debug'];

/**
 * Строка списка. props: { item, onPick } — item не мутируется: изменённая issue приходит новым объектом, и список
 * заменяет строку целиком (новая личность — новый компонент, ADR 0014 п. 2). Выбор (`.selected`) строка берёт из store `list`.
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
    // Решённая/архивная строка остаётся до следующего рефреша списка — зачёркнутой, со статусом (ORC-7).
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
          issueMenu(this.ctx, { x: e.clientX, y: e.clientY }, it);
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
            issueMenu(this.ctx, e.currentTarget, it);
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
