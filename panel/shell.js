// Общее для раскладок (ADR 0014 п. 6): слоты страницы → Outlet, таблица экранов маршрутов и шапка. Сами раскладки —
// layouts/sidebar.js и layouts/tab.js; выбор между ними — в app.js.
import { t } from './i18n.js';
import { h, icon } from './core/dom.js';
import { errText } from './core/errors.js';
import { toast } from './core/overlays.js';
import { router } from './core/router.js';
import { card, iss, state } from './core/state.js';
import { REQ, request } from './core/transport.js';
import { Outlet } from '../kit/panel/component.js';
import { Header } from './layouts/header.js';
import { viewConnections } from './views/connections.js';
import { reloadCard, viewIssue } from './views/issue.js';
import { refreshAll, viewIssues } from './views/issues.js';

// Экран маршрута → вьюха (async: запросы к воркеру). Новый экран — модуль в views/, маршрут в core/router.js и строка тут.
export const SCREENS = { connections: viewConnections, issues: viewIssues, issue: viewIssue };

/** Слоты страницы по id → Outlet(el, имя): документ ищет только раскладка, один раз на старте. */
export function createOutlets(doc, names) {
  return Object.fromEntries(names.map((name) => [name, new Outlet(doc.getElementById(name), name)]));
}

/** Узлы экрана, который сейчас в слоте (до Outlet.show): LegacyView держит их, пока новая вьюха не ответила. */
export const keepOf = (outlet) => (outlet.current?.root ? [...outlet.current.root.childNodes] : []);

/** Шапка в слот header; tools — кнопки, зависящие от раскладки. */
export const showHeader = (outlets, ctx, tools) => outlets.header.show(Header, ctx, { tools, refresh: legacyRefresh });

/** Кнопка обновления шапки для ещё не переведённых вьюх: что обновлять и крутится ли — по маршруту и прежним флагам. */
export function legacyRefresh() {
  const name = router.current.name;
  if (!state.conn || (name !== 'issues' && name !== 'issue')) {
    return null;
  }
  return name === 'issue'
    ? { run: reloadCard, busy: () => card.issueLoading || card.eventLoading }
    : { run: refreshAll, busy: () => iss.loading };
}

/** Сайдбар → полноэкранный таб с тем же подключением и открытой issue (tab.open пишет файл-маркер). */
export function openTabButton() {
  const open = async () => {
    const issueId = router.current.name === 'issue' ? router.current.params.id : null;
    try {
      await request(REQ.tabOpen, { connectionId: state.conn?.id ?? null, issueId });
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
