// Шапка страницы (ADR 0014 п. 6): не знает экранов — кнопку обновления берёт из ui.refreshKeys (экран пишет туда ключи
// своих запросов под имя слота), «инструменты раскладки» ей даёт снаружи раскладка.
import { Component } from '../../kit/panel/component.js';
import { t } from '../i18n.js';
import { append, clear, h, icon } from '../core/dom.js';
import { currentConn } from '../core/conn.js';
import { CONNECTIONS_OPTS, PING_OPTS, keys } from '../core/queries.js';
import { router } from '../core/router.js';
import { hasOrca } from '../core/transport.js';

/**
 * props: { tools: () => Node | null }. redraw() зовут после смены экрана; подключение — запрос connections.list и store
 * `conn`, версия воркера — запрос ping (шапка следит за ними сама), ключи обновления шапка читает из store. Экран без
 * ключей (подключения) — без кнопки.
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
    // Подпись подключения — из кеша connections.list: наблюдатель держит его живым и перерисовывает шапку при смене.
    this.shown = null;
    this.conns = this.query({ key: keys.connections(), ...CONNECTIONS_OPTS }, () => this.onConns());
    this.watch(
      this.ctx.stores.conn,
      (s) => s,
      () => this.redraw(),
    );
    // Версия воркера: вне Orca воркера нет — запроса тоже (ошибку ответа показывает app.js тостом).
    this.version = null;
    this.ping = this.query({ key: keys.ping(), enabled: hasOrca, ...PING_OPTS }, () => {
      if (this.pingVersion() !== this.version) {
        this.redraw();
      }
    });
    this.track(() => this.stopFetching?.());
    this.redraw();
  }

  pingVersion() {
    return this.ping.result.data?.version || null;
  }

  onConns() {
    const r = this.conns.result;
    if (!this.shown || ['data', 'status'].some((f) => this.shown[f] !== r[f])) {
      this.shown = r;
      this.redraw();
    }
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
    const conn = currentConn(this.ctx);
    this.version = this.pingVersion();
    // append(), не Element.append: условные кнопки дают false/null — нативный append вывел бы их текстом.
    append(clear(this.root), [
      icon('bug', 16),
      h('span', { class: 'title' }, 'Sentry'),
      conn
        ? h('span', { class: 'conn-label grow ellipsis', title: conn.name }, conn.name)
        : h('span', { class: 'grow' }),
      this.version && h('span', { class: 'version' }, `v${this.version}`),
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
      this.navButton(conn),
    ]);
  }

  /** «Подключения» на списке и карточке, «К списку» с экрана подключений (если подключение есть). */
  navButton(conn) {
    const name = router.current.name;
    if (conn && (name === 'issues' || name === 'issue')) {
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
      conn &&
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
