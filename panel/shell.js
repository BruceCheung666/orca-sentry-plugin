// Shared by the layouts (ADR 0014 item 6): page slots -> Outlet, the route screen table and the header. The layouts
// themselves are layouts/sidebar.js and layouts/tab.js; the choice between them is made in app.js.
import { t } from './i18n.js';
import { h, icon } from './core/dom.js';
import { errText } from './core/errors.js';
import { toast } from './core/overlays.js';
import { router } from './core/router.js';
import { currentConn } from './core/conn.js';
import { REQ, request } from './core/transport.js';
import { Outlet } from '../kit/panel/component.js';
import { Header } from './layouts/header.js';
import { viewConnections } from './views/connections.js';
import { viewIssue } from './views/issue.js';
import { viewIssues } from './views/issues.js';
import { refreshChanged } from './views/actions.js';
import { applyPoll } from './views/notify-bar.js';
import { PING_OPTS, keys } from './core/queries.js';

// Worker event names (worker/protocol.mjs EVENTS); build inlines only REQUESTS.
const EV_CONNECTIONS_CHANGED = 'connections.changed';
const EV_ISSUES_CHANGED = 'issues.changed';
const EV_MERGE_CHANGED = 'merge.changed';

// The header shows the worker version (an observer of the ping key); here the request shares the load with it, and a failure yields one toast.
export function checkWorker(ctx) {
  return ctx.query
    .fetch(keys.ping(), PING_OPTS)
    .catch((e) => ctx.overlays.toast(t('toast.workerNoReply', { error: errText(e) }), 'error'));
}

// Worker event subscriptions (called by app.js and tests). connections.changed does invalidation and render in one handler:
// Orca does not guarantee subscription order. issues.changed: { ids } goes to the cache, the poller's { fresh } (ORC-8) only to store notify.
export function wireEvents(ctx) {
  const { query, router: nav, stores } = ctx;
  query.onEvent(EV_CONNECTIONS_CHANGED, (_p, kit) => {
    kit.invalidate(keys.connections());
    nav.render();
  });
  query.onEvent(EV_ISSUES_CHANGED, (p) => {
    applyPoll(stores.notify, p);
    return refreshChanged(p, ctx);
  });
  // A merge proposal appeared or was settled (possibly by the other panel): the banner re-reads it.
  query.onEvent(EV_MERGE_CHANGED, (p, kit) => {
    for (const id of Array.isArray(p?.connectionIds) ? p.connectionIds : []) {
      kit.invalidate(keys.merge(id));
    }
  });
}

// Route screen -> view (async: worker requests); called as (ctx, connections.list data if the layout has already
// read it). The screen returns a description { Cls, props } (list, card, connections or a Notice with an error), and
// showMain mounts the component. A new screen is a module in views/, a route in core/router.js and a line here.
export const SCREENS = {
  connections: viewConnections,
  issues: viewIssues,
  issue: viewIssue,
};

/** Page slots by id -> Outlet(el, name): only the layout looks up the document, once at startup. */
export function createOutlets(doc, names) {
  return Object.fromEntries(names.map((name) => [name, new Outlet(doc.getElementById(name), name)]));
}

// Latest showMain call per slot: a stale one (displaced by a newer call) does not touch the page.
const latestCall = new WeakMap();

/**
 * Screen into the main slot: view(call) returns a description { Cls, props } (or null to leave the slot as is); the previous screen
 * stays in place and alive until the view answers, and Outlet.show replaces it in one step. call.destroyed is true if a
 * newer call took the slot meanwhile. A view error goes to the caller, the slot is unchanged.
 * Resolves when the screen is shown or displaced.
 */
export async function showMain(main, ctx, view) {
  const call = { destroyed: false };
  const prev = latestCall.get(main);
  if (prev) {
    prev.destroyed = true;
  }
  latestCall.set(main, call);
  const screen = await view(call);
  if (screen && !call.destroyed) {
    main.show(screen.Cls, ctx, screen.props);
  }
}

/** Header into the header slot; tools are the layout-dependent buttons. */
export const showHeader = (outlets, ctx, tools) => outlets.header.show(Header, ctx, { tools });

/** Sidebar -> fullscreen tab with the same connection and the open issue (tab.open writes the marker file). */
export function openTabButton(ctx) {
  const open = async () => {
    const issueId = router.current.name === 'issue' ? router.current.params.id : null;
    try {
      await request(REQ.tabOpen, { connectionId: currentConn(ctx)?.id ?? null, issueId });
    } catch (e) {
      toast(errText(e), 'error');
    }
  };
  return h(
    'button',
    { class: 'icon-btn', title: t('tab.open'), 'aria-label': t('tab.open'), onClick: open },
    icon('expand'),
  );
}
