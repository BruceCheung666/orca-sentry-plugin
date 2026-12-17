// Панель Orca Sentry: plain JS без зависимостей, общий для сайдбара и таба. Точка входа — тема, роутер, ctx kit,
// раскладка на слотах, подписки на события воркера; экраны — views/*.js, общее — core/*.js (ADR 0011), раскладки —
// layouts/*.js (ADR 0012, 0014). tools/build.mjs склеивает модули в один <script type="module">: порядок — MODULES
// в tools/build.mjs.
import { LOCALE, t } from './i18n.js';
import { initTheme } from './core/theme.js';
import { router } from './core/router.js';
import { state } from './core/state.js';
import { connState } from './core/conn.js';
import { REQ, hasOrca, request } from './core/transport.js';
import { errCode, errText } from './core/errors.js';
import { cardState, listState, notifyState, timeoutOf } from './core/queries.js';
import { toast } from './core/overlays.js';
import { wireEvents } from './shell.js';
import { SidebarLayout } from './layouts/sidebar.js';
import { TabLayout } from './layouts/tab.js';
import { connectDevtools, connectQueryDevtools } from '../kit/panel/devtools.js';
import { createLogger } from '../kit/panel/logger.js';
import { createQueryKit, retryByCode } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';

// Коды ошибок воркера (ERROR_CODES), после которых запрос стоит повторить один раз (ADR 0014 п. 5).
const RETRY_CODES = ['network_error', 'sentry_unavailable', 'timeout'];

let layout; // создаётся ниже: роутер зовёт его только после старта
router.mount(() => layout.show(router.current));

// Полноэкранный таб — custom editor (есть document); ветвление сайдбар/таб — только здесь и в layouts/tab.js.
const IN_TAB = hasOrca && !!window.orca.document;

document.documentElement.lang = LOCALE;
initTheme();

// ctx — общий объект зависимостей для компонентов kit (ADR 0014 п. 3).
// Фокус окна и показ панели будят список через kit (refetchOnFocus + staleTime), своих обработчиков у страницы нет.
const log = createLogger();
const query = createQueryKit({
  request,
  on: hasOrca ? (name, fn) => window.orca.plugin?.on?.(name, fn) : undefined,
  retry: retryByCode({ codeOf: errCode, codes: RETRY_CODES, max: 1 }),
  timeoutOf,
  focus: { window, document },
  log,
});
// Stores — только состояние интерфейса (ui.refreshKeys по слотам, card, list, conn, notify); данные воркера — в кеше query-core.
const ui = createStore({ refreshKeys: {} }, { name: 'ui' });
const cardStore = createStore(cardState(), { name: 'card' });
const listStore = createStore(listState(), { name: 'list' });
const connStore = createStore(connState(), { name: 'conn' });
const notifyStore = createStore(notifyState(), { name: 'notify' });
for (const store of [ui, cardStore, listStore, connStore, notifyStore]) {
  log.attachStore(store);
  connectDevtools(store);
}
log.attachQuery(query);
connectQueryDevtools(query);
const ctx = Object.freeze({
  query,
  log,
  stores: { ui, card: cardStore, list: listStore, conn: connStore, notify: notifyStore },
  router,
  request,
  t,
  overlays: { toast },
});

layout = IN_TAB ? new TabLayout(ctx) : new SidebarLayout(ctx);
if (IN_TAB) {
  layout.start();
} else {
  router.render();
}
if (hasOrca) {
  // Подключения и issues меняет и другая панель (сайдбар ↔ таб) — воркер шлёт события всем.
  wireEvents(ctx);
  // Воркер локали не знает: уведомления отдаём на языке панели (ADR 0009).
  request(REQ.notifyLocale, { locale: LOCALE }).catch(() => {});
  request(REQ.ping)
    .then((r) => {
      state.version = r?.version || null;
      layout.header.redraw();
    })
    .catch((e) => toast(t('toast.workerNoReply', { error: errText(e) }), 'error'));
}
