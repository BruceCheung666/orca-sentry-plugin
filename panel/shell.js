import { t } from './i18n.js';
import { $, clear, h, icon } from './core/dom.js';
import { router } from './core/router.js';
import { state, card, iss } from './core/state.js';
import { viewConnections } from './views/connections.js';
import { reloadCard, viewIssue } from './views/issue.js';
import { refreshAll, viewIssues } from './views/issues.js';

// Экран маршрута → вьюха (async: запросы к воркеру). Новый экран — модуль в views/, маршрут в core/router.js и строка тут.
const views = { connections: viewConnections, issues: viewIssues, issue: viewIssue };

export function renderHeader() {
  const onIssues = router.current.name === 'issues' && state.conn;
  const onCard = router.current.name === 'issue' && state.conn;
  clear($('#header')).append(
    icon('bug', 16),
    h('span', { class: 'title' }, 'Sentry'),
    state.conn
      ? h('span', { class: 'conn-label grow ellipsis', title: state.conn.name }, state.conn.name)
      : h('span', { class: 'grow' }),
    state.version && h('span', { class: 'version' }, `v${state.version}`),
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
  );
}

// Вьюхи async (запросы к воркеру): renderSeq не даёт устаревшему рендеру лечь поверх нового.
let renderSeq = 0;
export async function render() {
  const seq = ++renderSeq;
  const node = await views[router.current.name]();
  if (seq === renderSeq) {
    clear($('#main')).append(node);
    renderHeader();
    node.onMount?.();
  }
}
