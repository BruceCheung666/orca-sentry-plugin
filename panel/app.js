// Панель Orca Sentry: plain JS без зависимостей, общий для сайдбара и таба. Точка входа — тема, роутер, ctx kit,
// раскладка на слотах, подписки на события воркера; экраны — views/*.js, общее — core/*.js (ADR 0011), раскладки —
// layouts/*.js (ADR 0012, 0014). tools/build.mjs склеивает модули в один <script type="module">: порядок — MODULES
// в tools/build.mjs.
import { LOCALE, t } from './i18n.js';
import { initTheme } from './core/theme.js';
import { router } from './core/router.js';
import { iss, notif, state } from './core/state.js';
import { REQ, hasOrca, request } from './core/transport.js';
import { errCode, errText } from './core/errors.js';
import { timeoutOf } from './core/queries.js';
import { toast } from './core/overlays.js';
import { bindKit, refreshChanged } from './views/actions.js';
import { FOCUS_REFRESH_MS, refreshAll } from './views/issues.js';
import { renderNotifyBar } from './views/notify-bar.js';
import { SidebarLayout } from './layouts/sidebar.js';
import { TabLayout } from './layouts/tab.js';
import { connectDevtools, connectQueryDevtools } from '../kit/panel/devtools.js';
import { createLogger } from '../kit/panel/logger.js';
import { createQueryKit, retryByCode } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';

// Имя события воркера (worker/protocol.mjs EVENTS) — build инлайнит только REQUESTS.
const EV_CONNECTIONS_CHANGED = 'connections.changed';
const EV_ISSUES_CHANGED = 'issues.changed';
// Коды ошибок воркера (ERROR_CODES), после которых запрос стоит повторить один раз (ADR 0014 п. 5).
const RETRY_CODES = ['network_error', 'sentry_unavailable', 'timeout'];

let layout; // создаётся ниже: роутер зовёт его только после старта
router.mount(() => layout.show(router.current));

// Полноэкранный таб — custom editor (есть document); ветвление сайдбар/таб — только здесь и в layouts/tab.js.
const IN_TAB = hasOrca && !!window.orca.document;

document.documentElement.lang = LOCALE;
initTheme();

// ctx — общий объект зависимостей для компонентов kit (ADR 0014 п. 3); stores/query-ключи добавляют тикеты миграции.
const log = createLogger();
const query = createQueryKit({
  request,
  on: hasOrca ? (name, fn) => window.orca.plugin?.on?.(name, fn) : undefined,
  retry: retryByCode({ codeOf: errCode, codes: RETRY_CODES, max: 1 }),
  timeoutOf,
  focus: { window, document },
  log,
});
// ui.refreshKeys — { [слот]: префиксы ключей }: экран пишет свои, шапка по ним крутит и обновляет кнопку. card.closed — свёрнутые
// секции карточки: переживают переход между событиями и issues.
const ui = createStore({ refreshKeys: {} }, { name: 'ui' });
const cardStore = createStore({ closed: [] }, { name: 'card' });
log.attachStore(ui);
log.attachStore(cardStore);
bindKit(query);
log.attachQuery(query);
connectDevtools(ui);
connectDevtools(cardStore);
connectQueryDevtools(query);
const ctx = Object.freeze({ query, log, stores: { ui, card: cardStore }, router, request, t, overlays: { toast } });

layout = IN_TAB ? new TabLayout(ctx) : new SidebarLayout(ctx);
if (IN_TAB) {
  layout.start();
} else {
  router.render();
}
// При whenHidden: keep событий показа может не быть (pitfalls) — это страховка, основной рефреш по кнопке.
// В табе список слева виден на любом маршруте, пока есть подключение (без него — body.no-side).
const listVisible = () => (IN_TAB ? !document.body.classList.contains('no-side') : router.current.name === 'issues');
const issuesShown = () => listVisible() && iss.loaded && !document.hidden;
document.addEventListener('visibilitychange', () => issuesShown() && refreshAll());
window.addEventListener('focus', () => issuesShown() && Date.now() - iss.loadedAt > FOCUS_REFRESH_MS && refreshAll());
if (hasOrca) {
  // Подключения меняет и другая открытая панель (сайдбар ↔ таб) — воркер шлёт событие всем.
  // На списке смена активного сбрасывает фильтры (viewIssues → resetIssues) и перезагружает его.
  window.orca.plugin?.on?.(EV_CONNECTIONS_CHANGED, () => router.render());
  window.orca.plugin?.on?.(EV_ISSUES_CHANGED, (p) => {
    notif.unseen += Number(p?.fresh) || 0;
    notif.checkedAt = Number(p?.checkedAt) || notif.checkedAt;
    renderNotifyBar();
  });
  // Воркер локали не знает: уведомления отдаём на языке панели (ADR 0009).
  request(REQ.notifyLocale, { locale: LOCALE }).catch(() => {});
  // То же событие шлёт поллер ORC-8 с { fresh } — здесь только апдейты issues ({ ids }).
  window.orca.plugin?.on?.(
    EV_ISSUES_CHANGED,
    (p) => Array.isArray(p?.ids) && refreshChanged(p.ids.map(String), p.connectionId),
  );
  request(REQ.ping)
    .then((r) => {
      state.version = r?.version || null;
      layout.header.redraw();
    })
    .catch((e) => toast(t('toast.workerNoReply', { error: errText(e) }), 'error'));
}
