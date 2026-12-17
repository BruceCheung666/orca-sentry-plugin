// Панель Orca Sentry: plain JS без зависимостей, общий для сайдбара и таба. Точка входа — тема, роутер, раскладка,
// подписки на события воркера; экраны — views/*.js, общее — core/*.js (ADR 0011), раскладка таба — layouts/tab.js
// (ADR 0012). tools/build.mjs склеивает модули в один <script type="module">: порядок — MODULES в tools/build.mjs.
import { LOCALE, t } from './i18n.js';
import { syncTheme } from './core/theme.js';
import { router } from './core/router.js';
import { iss, notif, state } from './core/state.js';
import { REQ, hasOrca, request } from './core/transport.js';
import { errText } from './core/errors.js';
import { toast } from './core/overlays.js';
import { refreshChanged } from './views/actions.js';
import { FOCUS_REFRESH_MS, refreshAll } from './views/issues.js';
import { renderNotifyBar } from './views/notify-bar.js';
import { render, renderHeader } from './shell.js';
import { mountTab } from './layouts/tab.js';

// Имя события воркера (worker/protocol.mjs EVENTS) — build инлайнит только REQUESTS.
const EV_CONNECTIONS_CHANGED = 'connections.changed';
const EV_ISSUES_CHANGED = 'issues.changed';

router.mount(render);

// Полноэкранный таб — custom editor (есть document); ветвление сайдбар/таб — только здесь и в layouts/tab.js.
const IN_TAB = hasOrca && !!window.orca.document;

document.documentElement.lang = LOCALE;
syncTheme();
new MutationObserver(syncTheme).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['style', 'class', 'data-theme'],
});
new MutationObserver(syncTheme).observe(document.head, { childList: true, subtree: true, characterData: true });
window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', syncTheme);
if (hasOrca) {
  window.orca.on?.('theme', syncTheme);
}

renderHeader();
if (IN_TAB) {
  mountTab();
} else {
  render();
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
  window.orca.plugin?.on?.(EV_CONNECTIONS_CHANGED, () => render());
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
      renderHeader();
    })
    .catch((e) => toast(t('toast.workerNoReply', { error: errText(e) }), 'error'));
}
