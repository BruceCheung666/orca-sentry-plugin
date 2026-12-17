// Шапка страницы (ADR 0014 п. 6): не знает экранов — кнопку обновления берёт из ui.refreshKeys (экран пишет туда ключи
// своих запросов под имя слота), «инструменты раскладки» ей даёт снаружи раскладка.
import { Component } from '../../kit/panel/component.js';
import { t } from '../i18n.js';
import { append, clear, h, icon } from '../core/dom.js';
import { router } from '../core/router.js';
import { state } from '../core/state.js';

/**
 * props: { tools: () => Node | null }. redraw() зовут после смены экрана и ответа ping — пока подключение и версия
 * живут в core/state.js; ключи обновления шапка читает из store сама. Экран без ключей (подключения) — без кнопки.
 */
export class Header extends Component {
  render() {
    return h('div', { class: 'slot-root' });
  }

  mounted() {
    this.fetching = 0;
    this.watch(
      this.ctx.stores.ui,
      (s) => s.refreshKeys,
      () => this.redraw(),
    );
    this.track(() => this.stopFetching?.());
    this.redraw();
  }

  /** Ключи слота main, если они есть, иначе всех слотов: в табе на карточке обновляется карточка, на подсказке — список. */
  refreshPrefixes() {
    // На экране подключений кнопки нет, хотя список слева в табе живёт и публикует свои ключи.
    if (router.current.name === 'connections') {
      return [];
    }
    const { refreshKeys } = this.ctx.stores.ui.get();
    return refreshKeys.main?.length ? refreshKeys.main : Object.values(refreshKeys).flat();
  }

  /** Кнопка обновления: по ключам запросов экрана (крутится, пока они идут); без ключей кнопки нет. */
  refreshTarget() {
    const prefixes = this.refreshPrefixes();
    if (prefixes.length === 0) {
      this.watchFetching(null);
      return null;
    }
    this.watchFetching(prefixes);
    return { run: () => this.ctx.query.refetch(...prefixes), busy: () => this.fetching > 0 };
  }

  watchFetching(prefixes) {
    this.stopFetching?.();
    this.stopFetching = null;
    if (!prefixes) {
      this.fetching = 0;
      return;
    }
    this.stopFetching = this.ctx.query.fetching(prefixes, (n) => {
      this.fetching = n;
      this.$('.refresh-btn')?.classList.toggle('spin', n > 0);
    });
  }

  redraw() {
    if (this.destroyed) {
      return;
    }
    const refresh = this.refreshTarget();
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
            class: `icon-btn refresh-btn${refresh.busy() ? ' spin' : ''}`,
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
