// Раскладка полноэкранного таба (ORC-6, ADR 0012): слева список (aside#side), справа экран маршрута (main) — карточка,
// подключения или подсказка. Вьюхи те же, что в сайдбаре; таб — custom editor файла-маркера Sentry.sentry: с чего
// начать и что показать после повторного tab.open, говорит маркер { connectionId, issueId } и событие tab.show.
import { t } from '../i18n.js';
import { $, clear, h, icon } from '../core/dom.js';
import { router } from '../core/router.js';
import { card, iss, pickConn, state } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { viewConnections } from '../views/connections.js';
import { openIssue, viewIssue } from '../views/issue.js';
import { issuesMessage, viewIssues } from '../views/issues.js';
import { layout, renderHeader } from '../shell.js';

// Уже этого список не помещается рядом с карточкой — становится drawer'ом (как у Git Control).
const TAB_COMPACT_PX = 820;
// Имя события воркера (worker/protocol.mjs EVENTS.tabShow) — build инлайнит только REQUESTS.
const EV_TAB_SHOW = 'tab.show';

const idOf = (v) => (typeof v === 'string' && v ? v : null);

/** Текст документа-маркера → { connectionId, issueId }; битый или пустой файл — «ничего не выбрано». */
export function parseMarker(text) {
  try {
    const v = JSON.parse(text);
    return { connectionId: idOf(v?.connectionId), issueId: idOf(v?.issueId) };
  } catch {
    return { connectionId: null, issueId: null };
  }
}

/** Событие tab.show → { connectionId, issueId } для этого таба; null — событие другого workspace. */
export function tabShowTarget(payload, ownWs) {
  const ws = idOf(payload?.workspaceId);
  if (ws && ownWs && ws !== ownWs) {
    return null;
  }
  return { connectionId: idOf(payload?.connectionId), issueId: idOf(payload?.issueId) };
}

const docText = (doc) => (doc?.content?.kind === 'text' ? doc.content.text : '');

// Для какого подключения нарисован список слева: список перерисовывается только при смене подключения.
let sideConnId = null;
let tabSeq = 0;

const isCompact = () => window.innerWidth <= TAB_COMPACT_PX;

function setDrawer(open) {
  document.body.classList.toggle('drawer-open', open && isCompact());
}

// Без выбранной issue справа только подсказка — в узком табе список сразу открыт.
const autoDrawer = () => setDrawer(router.current.name === 'issues' && sideConnId !== null);

function syncCompact() {
  const body = document.body;
  if (body.classList.contains('compact') === isCompact()) {
    return;
  }
  // Смена режима — без анимации drawer'а (иначе он «уезжает» при каждом сужении окна).
  body.classList.add('resizing');
  body.classList.toggle('compact', isCompact());
  autoDrawer();
  requestAnimationFrame(() => requestAnimationFrame(() => body.classList.remove('resizing')));
}

function drawerToggle() {
  return h(
    'button',
    {
      class: 'icon-btn drawer-toggle',
      title: t('tab.toggleList'),
      'aria-label': t('tab.toggleList'),
      onClick: () => setDrawer(!document.body.classList.contains('drawer-open')),
    },
    icon('list'),
  );
}

function markSelected(id) {
  state.selectedId = id;
  for (const row of document.querySelectorAll('#side .issue')) {
    row.classList.toggle('selected', row.dataset.id === id);
  }
}

function setSide(node) {
  document.body.classList.toggle('no-side', !node);
  const side = clear($('#side'));
  if (node) {
    side.append(node);
    node.onMount?.();
  }
}

function pickIssueHint() {
  return h('div', { class: 'view' }, issuesMessage('list', t('tab.pickIssue'), t('tab.pickIssueHint')));
}

async function renderTab() {
  const seq = ++tabSeq;
  const data = await request(REQ.connectionsList).catch(() => null);
  if (seq !== tabSeq) {
    return;
  }
  const conn = data && pickConn(data);
  let node;
  if (!conn) {
    // Нет подключения или список не прочитан: экран подключений во всю ширину (ошибку и «Повторить» рисует он сам).
    sideConnId = null;
    setSide(null);
    router.replace('connections');
    node = await viewConnections(data ?? undefined);
  } else {
    if (sideConnId !== conn.id || !$('#side .issues-view')) {
      state.backScroll = null; // прокрутка «Назад» — для #main сайдбара; в табе список не уходит со страницы
      const list = await viewIssues();
      if (seq !== tabSeq) {
        return;
      }
      sideConnId = conn.id;
      setSide(list);
    }
    // Карточка осталась от прежнего подключения (issue другой org) — закрыть.
    if (router.current.name === 'issue' && card.connId !== conn.id) {
      router.replace('issues');
    }
    const name = router.current.name;
    node = name === 'connections' ? await viewConnections(data) : name === 'issue' ? await viewIssue() : null;
    if (router.current.name !== name || !node) {
      markSelected(null);
      node = pickIssueHint();
    }
  }
  if (seq !== tabSeq) {
    return;
  }
  clear($('#main')).append(node);
  renderHeader();
  node.onMount?.();
  autoDrawer();
}

// Маркер и tab.show приходят парой на один tab.open — по очереди, второй то же самое уже не перерисует.
let showQueue = Promise.resolve();

function show(target) {
  showQueue = showQueue.then(() => showTarget(target)).catch(() => {});
  return showQueue;
}

/** Открыть в табе { connectionId, issueId } из маркера/tab.open — это всегда действие пользователя (ORC-6). */
async function showTarget({ connectionId, issueId }) {
  const switchConn = connectionId && connectionId !== state.conn?.id;
  if (switchConn) {
    state.pinnedId = connectionId;
  }
  if (switchConn || !sideConnId) {
    await router.render();
  }
  // Подключения из маркера уже нет (подставлено активное) — его issue из другой org не открываем.
  if (!issueId || !iss.connId || (connectionId && connectionId !== iss.connId)) {
    return;
  }
  markSelected(issueId);
  if (router.current.name === 'issue' && router.current.params.id === issueId && card.connId === iss.connId) {
    setDrawer(false);
    return;
  }
  openIssue(issueId);
}

/** Вход таба (app.js при IN_TAB): своя раскладка, старт из маркера, затем его изменения и tab.show. */
export async function mountTab() {
  state.pinConn = true;
  Object.assign(layout, { render: renderTab, headerTools: drawerToggle });
  syncCompact();
  window.addEventListener('resize', syncCompact);
  $('#drawer-backdrop')?.addEventListener('click', () => setDrawer(false));
  // tab.show приходит во все фреймы плагина: чужой workspace — не нам. readContext отвечает про фокусный workspace —
  // свой он, пока таб виден; id не узнали — принимаем все, как раньше.
  let ownWs = null;
  const readOwnWs = () =>
    window.orca.host
      ?.call('workspace.readContext', {})
      .then((c) => {
        ownWs = idOf(c?.workspaceId);
      })
      .catch(() => {});
  readOwnWs();
  document.addEventListener('visibilitychange', () => !document.hidden && readOwnWs());
  window.orca.plugin?.on?.(EV_TAB_SHOW, (p) => {
    const target = tabShowTarget(p, ownWs);
    if (target) {
      show(target);
    }
  });
  let last = docText(await window.orca.document.get().catch(() => null));
  const start = parseMarker(last);
  state.pinnedId = start.connectionId;
  show(start);
  // onDidChange сначала повторяет текущий документ — его уже показали.
  window.orca.document.onDidChange?.((doc) => {
    const text = docText(doc);
    if (text !== last) {
      last = text;
      show(parseMarker(text));
    }
  });
}
