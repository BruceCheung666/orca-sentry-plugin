// Шапка страницы (ADR 0014 п. 6): не знает экранов — кнопку обновления и «инструменты раскладки» ей дают снаружи.
import { Component } from '../../kit/panel/component.js';
import { t } from '../i18n.js';
import { append, clear, h, icon } from '../core/dom.js';
import { router } from '../core/router.js';
import { state } from '../core/state.js';

/**
 * props: { tools: () => Node | null, refresh: () => { run(), busy(): boolean } | null }.
 * redraw() зовут после смены экрана и ответа ping — пока состояние живёт в core/state.js; с ui.refreshKeys (ORC-28+)
 * шапка станет подписчиком, и redraw уйдёт.
 */
export class Header extends Component {
  render() {
    return h('div', { class: 'slot-root' });
  }

  mounted() {
    this.redraw();
  }

  redraw() {
    if (this.destroyed) {
      return;
    }
    const refresh = this.props.refresh();
    // append(), не Element.append: условные кнопки дают false/null — нативный append вывел бы их текстом.
    append(clear(this.root), [
      icon('bug', 16),
      h('span', { class: 'title' }, 'Sentry'),
      state.conn
        ? h('span', { class: 'conn-label grow ellipsis', title: state.conn.name }, state.conn.name)
        : h('span', { class: 'grow' }),
      state.version && h('span', { class: 'version' }, `v${state.version}`),
      this.props.tools(),
      refresh &&
        h(
          'button',
          {
            id: 'refresh-btn',
            class: `icon-btn${refresh.busy() ? ' spin' : ''}`,
            title: t('common.refresh'),
            'aria-label': t('common.refresh'),
            onClick: () => refresh.run(),
          },
          icon('refresh'),
        ),
      this.navButton(),
    ]);
  }

  /** «Подключения» на списке и карточке, «К списку» с экрана подключений (если подключение есть). */
  navButton() {
    const name = router.current.name;
    if (state.conn && (name === 'issues' || name === 'issue')) {
      return h(
        'button',
        {
          class: 'icon-btn',
          title: t('connections.title'),
          'aria-label': t('connections.title'),
          onClick: () => router.go('connections'),
        },
        icon('plug'),
      );
    }
    return (
      name === 'connections' &&
      state.conn &&
      h(
        'button',
        {
          class: 'icon-btn',
          title: t('issues.backToList'),
          'aria-label': t('issues.backToList'),
          onClick: () => router.go('issues'),
        },
        icon('list'),
      )
    );
  }
}
