// Общее для раскладок (ADR 0014 п. 6): слоты страницы → Outlet, таблица экранов маршрутов и шапка. Сами раскладки —
// layouts/sidebar.js и layouts/tab.js; выбор между ними — в app.js.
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

// Имена событий воркера (worker/protocol.mjs EVENTS) — build инлайнит только REQUESTS.
const EV_CONNECTIONS_CHANGED = 'connections.changed';
const EV_ISSUES_CHANGED = 'issues.changed';

// Версию воркера показывает шапка (наблюдатель ключа ping); здесь запрос делит с ней загрузку, а отказ — один тост.
export function checkWorker(ctx) {
  return ctx.query
    .fetch(keys.ping(), PING_OPTS)
    .catch((e) => ctx.overlays.toast(t('toast.workerNoReply', { error: errText(e) }), 'error'));
}

// Подписки на события воркера (app.js и тесты зовут её). connections.changed — инвалидация и рендер одним обработчиком:
// порядок подписок у Orca не гарантирован. issues.changed: { ids } — кеш, { fresh } поллера (ORC-8) — только store notify.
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
}

// Экран маршрута → вьюха (async: запросы к воркеру); вызывается как (ctx, данные connections.list, если раскладка их уже
// читала). Экран отдаёт описание { Cls, props } (список, карточка, подключения или Notice с ошибкой) — компонент ставит
// showMain. Новый экран — модуль в views/, маршрут в core/router.js и строка тут.
export const SCREENS = {
  connections: viewConnections,
  issues: viewIssues,
  issue: viewIssue,
};

/** Слоты страницы по id → Outlet(el, имя): документ ищет только раскладка, один раз на старте. */
export function createOutlets(doc, names) {
  return Object.fromEntries(names.map((name) => [name, new Outlet(doc.getElementById(name), name)]));
}

// Последний вызов showMain по слоту: устаревший (его вытеснил более новый) не трогает страницу.
const latestCall = new WeakMap();

/**
 * Экран в слот main: view(call) отдаёт описание { Cls, props } (или null — оставить слот как есть); прежний экран остаётся
 * на месте и живым, пока вьюха не ответила, — Outlet.show заменяет его одним шагом. call.destroyed — true, если слот
 * успел занять более новый вызов. Ошибка view уходит вызывающему, слот не меняется.
 * Резолвится, когда экран показан или вытеснен.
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

/** Шапка в слот header; tools — кнопки, зависящие от раскладки. */
export const showHeader = (outlets, ctx, tools) => outlets.header.show(Header, ctx, { tools });

/** Сайдбар → полноэкранный таб с тем же подключением и открытой issue (tab.open пишет файл-маркер). */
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
