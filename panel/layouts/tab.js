// Fullscreen tab layout (ORC-6, ADR 0012, ADR 0014 item 6): the list is on the left (aside#side, IssueList), the route
// screen (main) on the right: card, connections or a hint. The screens are the same as in the sidebar; the tab is a custom
// editor of the marker file Sentry.sentry: where to start and what to show after a repeated tab.open is told by the marker
// { connectionId, issueId } and the tab.show event.
import { t } from '../i18n.js';
import { h, icon } from '../core/dom.js';
import { router } from '../core/router.js';
import { CONNECTIONS_OPTS, keys } from '../core/queries.js';
import { currentConn, pinTo, settleConn } from '../core/conn.js';
import { SCREENS, createOutlets, showHeader, showMain } from '../shell.js';
import { Notice } from '../views/notice.js';
import { IssueList, openIssue } from '../views/issues.js';

// Narrower than this the list no longer fits beside the card and becomes a drawer (as in Git Control).
const TAB_COMPACT_PX = 820;
// Worker event name (worker/protocol.mjs EVENTS.tabShow); build inlines only REQUESTS.
const EV_TAB_SHOW = 'tab.show';

const idOf = (v) => (typeof v === 'string' && v ? v : null);

/** Marker document text -> { connectionId, issueId }; a broken or empty file means "nothing selected". */
export function parseMarker(text) {
  try {
    const v = JSON.parse(text);
    return { connectionId: idOf(v?.connectionId), issueId: idOf(v?.issueId) };
  } catch {
    return { connectionId: null, issueId: null };
  }
}

/** tab.show event -> { connectionId, issueId } for this tab; null means the event is for another workspace. */
export function tabShowTarget(payload, ownWs) {
  const ws = idOf(payload?.workspaceId);
  if (ws && ownWs && ws !== ownWs) {
    return null;
  }
  return { connectionId: idOf(payload?.connectionId), issueId: idOf(payload?.issueId) };
}

const docText = (doc) => (doc?.content?.kind === 'text' ? doc.content.text : '');

const isCompact = () => window.innerWidth <= TAB_COMPACT_PX;

export class TabLayout {
  /** @param {object} ctx  @param {{ doc?: Document, screens?: object, readConnections?: () => Promise<object> }} [o]
   *  doc/screens/readConnections are test overrides */
  constructor(
    ctx,
    {
      doc = document,
      screens = SCREENS,
      readConnections = () => ctx.query.fetch(keys.connections(), CONNECTIONS_OPTS),
    } = {},
  ) {
    this.ctx = ctx;
    this.doc = doc;
    this.screens = screens;
    this.readConnections = readConnections;
    this.outlets = createOutlets(doc, ['header', 'banner', 'main', 'side']);
    this.header = showHeader(this.outlets, ctx, () => this.drawerToggle());
    // Which connection the left list was drawn for: the list is redrawn only when the connection changes.
    this.sideConnId = null;
    // The marker and tab.show arrive as a pair for one tab.open; handled in turn, the second one redraws nothing new.
    this.showQueue = Promise.resolve();
  }

  /** The single screen-change point: resolves when the screen is shown (or displaced by a newer one). */
  show() {
    return showMain(this.outlets.main, this.ctx, (call) => this.mainView(call));
  }

  setDrawer(open) {
    this.doc.body.classList.toggle('drawer-open', open && isCompact());
  }

  // With no issue selected only a hint is on the right; in a narrow tab the list is open right away.
  autoDrawer() {
    this.setDrawer(router.current.name === 'issues' && this.sideConnId !== null);
  }

  syncCompact() {
    const body = this.doc.body;
    if (body.classList.contains('compact') === isCompact()) {
      return;
    }
    // A mode change skips the drawer animation (otherwise it slides away on every window narrowing).
    body.classList.add('resizing');
    body.classList.toggle('compact', isCompact());
    this.autoDrawer();
    requestAnimationFrame(() => requestAnimationFrame(() => body.classList.remove('resizing')));
  }

  drawerToggle() {
    return h(
      'button',
      {
        class: 'icon-btn drawer-toggle',
        title: t('tab.toggleList'),
        'aria-label': t('tab.toggleList'),
        onClick: () => this.setDrawer(!this.doc.body.classList.contains('drawer-open')),
      },
      icon('list'),
    );
  }

  // List rows listen to store `list` and toggle `.selected` themselves.
  markSelected(id) {
    this.ctx.stores.list.set({ selectedId: id }, 'list/select');
  }

  pickIssueHint() {
    return { Cls: Notice, props: { icon: 'list', title: t('tab.pickIssue'), text: t('tab.pickIssueHint') } };
  }

  /** The main view: connection -> left list (on change) -> route screen description. A stale call (call.destroyed) yields null. */
  async mainView(call) {
    const { side } = this.outlets;
    const data = await this.readConnections().catch(() => null);
    if (call.destroyed) {
      return null;
    }
    const conn = data && settleConn(this.ctx, data);
    let screen;
    if (!conn) {
      // No connection or the list was not read: the connections screen at full width (it draws the error and "Retry" itself).
      this.sideConnId = null;
      side.clear();
      this.doc.body.classList.add('no-side');
      router.replace('connections');
      screen = await this.screens.connections(this.ctx, data ?? undefined);
    } else {
      // The previous list stays until the connections are read (await above); a different connection gets a new list.
      if (this.sideConnId !== conn.id || !side.current) {
        side.show(IssueList, this.ctx, { connectionId: conn.id });
        this.sideConnId = conn.id;
        this.doc.body.classList.remove('no-side');
      }
      // The card is left over from the previous connection (an issue of another org): close it.
      if (router.current.name === 'issue' && this.ctx.stores.card.get().connectionId !== conn.id) {
        router.replace('issues');
      }
      const name = router.current.name;
      screen =
        name === 'connections'
          ? await this.screens.connections(this.ctx, data)
          : name === 'issue'
            ? await this.screens.issue(this.ctx, data)
            : null;
      if (router.current.name !== name || !screen) {
        this.markSelected(null);
        screen = this.pickIssueHint();
      }
    }
    if (call.destroyed) {
      return null;
    }
    this.header.redraw();
    this.autoDrawer();
    return screen;
  }

  enqueue(target) {
    this.showQueue = this.showQueue.then(() => this.showTarget(target)).catch(() => {});
    return this.showQueue;
  }

  /** Open { connectionId, issueId } from the marker/tab.open in the tab; this is always a user action (ORC-6). */
  async showTarget({ connectionId, issueId }) {
    const switchConn = connectionId && connectionId !== currentConn(this.ctx)?.id;
    if (switchConn) {
      pinTo(this.ctx, connectionId);
    }
    if (switchConn || !this.sideConnId) {
      await router.render();
    }
    // The marker's connection is gone (the active one was substituted): do not open its issue from another org.
    const listConn = this.sideConnId;
    if (!issueId || !listConn || (connectionId && connectionId !== listConn)) {
      return;
    }
    this.markSelected(issueId);
    if (
      router.current.name === 'issue' &&
      router.current.params.id === issueId &&
      this.ctx.stores.card.get().connectionId === listConn
    ) {
      this.setDrawer(false);
      return;
    }
    openIssue(this.ctx, listConn, issueId);
  }

  /** Tab entry point (app.js when IN_TAB): start from the marker, then follow its changes and tab.show. */
  async start() {
    this.ctx.stores.conn.set({ pinConn: true }, 'conn/pinMode');
    this.syncCompact();
    window.addEventListener('resize', () => this.syncCompact());
    this.doc.getElementById('drawer-backdrop')?.addEventListener('click', () => this.setDrawer(false));
    // tab.show reaches all plugin frames: another workspace's event is not ours. readContext answers for the focused
    // workspace, which is ours while the tab is visible; if the id is unknown, accept everything, as before.
    let ownWs = null;
    const readOwnWs = () =>
      window.orca.host
        ?.call('workspace.readContext', {})
        .then((c) => {
          ownWs = idOf(c?.workspaceId);
        })
        .catch(() => {});
    readOwnWs();
    this.doc.addEventListener('visibilitychange', () => !this.doc.hidden && readOwnWs());
    window.orca.plugin?.on?.(EV_TAB_SHOW, (p) => {
      const target = tabShowTarget(p, ownWs);
      if (target) {
        this.enqueue(target);
      }
    });
    let last = docText(await window.orca.document.get().catch(() => null));
    const start = parseMarker(last);
    pinTo(this.ctx, start.connectionId);
    this.enqueue(start);
    // onDidChange first replays the current document, which was already shown.
    window.orca.document.onDidChange?.((doc) => {
      const text = docText(doc);
      if (text !== last) {
        last = text;
        this.enqueue(parseMarker(text));
      }
    });
  }
}
