// Page header (ADR 0014 item 6): it knows no screens; it takes the refresh button from ui.refreshKeys (a screen writes
// its query keys there under the slot name), and the layout supplies the "layout tools" from outside.
import { Component } from '../../kit/panel/component.js';
import { t } from '../i18n.js';
import { append, clear, h, icon } from '../core/dom.js';
import { currentConn } from '../core/conn.js';
import { CONNECTIONS_OPTS, PING_OPTS, keys } from '../core/queries.js';
import { router } from '../core/router.js';
import { hasOrca } from '../core/transport.js';

/**
 * props: { tools: () => Node | null }. redraw() is called after a screen change; the connection is the connections.list
 * query and store `conn`, the worker version is the ping query (the header watches them itself), and the refresh keys
 * are read from the store. A screen without keys (connections) gets no button.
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
    // The connection label comes from the connections.list cache: the observer keeps it alive and redraws the header on change.
    this.shown = null;
    this.conns = this.query({ key: keys.connections(), ...CONNECTIONS_OPTS }, () => this.onConns());
    this.watch(
      this.ctx.stores.conn,
      (s) => s,
      () => this.redraw(),
    );
    // Worker version: outside Orca there is no worker, so no request either (app.js shows a reply error as a toast).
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

  /** Keys of the main slot if present, otherwise of all slots: in the tab the card refreshes the card, the hint screen refreshes the list. */
  refreshPrefixes() {
    // The connections screen has no button, although the left list in the tab is alive and publishes its keys.
    if (router.current.name === 'connections') {
      return [];
    }
    const { refreshKeys } = this.ctx.stores.ui.get();
    return refreshKeys.main?.length ? refreshKeys.main : Object.values(refreshKeys).flat();
  }

  /** Refresh button: by the screen's query keys (spins while they run); no keys, no button. */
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
    // append(), not Element.append: conditional buttons yield false/null, and native append would print them as text.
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

  /** "Connections" on the list and card, "To list" from the connections screen (if a connection exists). */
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
