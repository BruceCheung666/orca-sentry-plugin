import { t } from './i18n.js';
import { $, append, clear, h, icon } from './core/dom.js';
import { errText } from './core/errors.js';
import { toast } from './core/overlays.js';
import { router } from './core/router.js';
import { state, card, iss } from './core/state.js';
import { REQ, request } from './core/transport.js';
import { viewConnections } from './views/connections.js';
import { reloadCard, viewIssue } from './views/issue.js';
import { refreshAll, viewIssues } from './views/issues.js';

// Экран маршрута → вьюха (async: запросы к воркеру). Новый экран — модуль в views/, маршрут в core/router.js и строка тут.
const views = { connections: viewConnections, issues: viewIssues, issue: viewIssue };

// Раскладка страницы: по умолчанию сайдбар (экран маршрута — в #main); таб подменяет её в layouts/tab.js (ADR 0012).
export const layout = { render: renderMain, headerTools: openTabButton };

/** Сайдбар → полноэкранный таб с тем же подключением и открытой issue (tab.open пишет файл-маркер). */
function openTabButton() {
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

export function renderHeader() {
  const onIssues = router.current.name === 'issues' && state.conn;
  const onCard = router.current.name === 'issue' && state.conn;
  // append(), не Element.append: условные кнопки дают false/null — нативный append вывел бы их текстом.
  append(clear($('#header')), [
    icon('bug', 16),
    h('span', { class: 'title' }, 'Sentry'),
    state.conn
      ? h('span', { class: 'conn-label grow ellipsis', title: state.conn.name }, state.conn.name)
      : h('span', { class: 'grow' }),
    state.version && h('span', { class: 'version' }, `v${state.version}`),
    layout.headerTools(),
    (onIssues || onCard) &&
      h(
        'button',
        {
          id: 'refresh-btn',
          class: `icon-btn${(onCard ? card.issueLoading || card.eventLoading : iss.loading) ? ' spin' : ''}`,
          title: t('common.refresh'),
          'aria-label': t('common.refresh'),
          onClick: () => (onCard ? reloadCard() : refreshAll()),
        },
        icon('refresh'),
      ),
    onIssues || onCard
      ? h(
          'button',
          {
            class: 'icon-btn',
            title: t('connections.title'),
            'aria-label': t('connections.title'),
            onClick: () => router.go('connections'),
          },
          icon('plug'),
        )
      : router.current.name === 'connections' &&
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
        ),
  ]);
}

export const render = () => layout.render();

// Вьюхи async (запросы к воркеру): renderSeq не даёт устаревшему рендеру лечь поверх нового.
let renderSeq = 0;
async function renderMain() {
  const seq = ++renderSeq;
  const node = await views[router.current.name]();
  if (seq === renderSeq) {
    clear($('#main')).append(node);
    renderHeader();
    node.onMount?.();
  }
}
