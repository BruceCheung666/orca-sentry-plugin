// Раскладка полноэкранного таба (ORC-6, ADR 0012, ADR 0014 п. 6): слева список (aside#side), справа экран маршрута (main) —
// карточка, подключения или подсказка. Вьюхи те же, что в сайдбаре (через LegacyView до миграции); таб — custom editor
// файла-маркера Sentry.sentry: с чего начать и что показать после повторного tab.open, говорит маркер
// { connectionId, issueId } и событие tab.show.
import { t } from '../i18n.js';
import { h, icon } from '../core/dom.js';
import { router } from '../core/router.js';
import { card, iss, pickConn, state } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { SCREENS, createOutlets, keepOf, showHeader } from '../shell.js';
import { openIssue } from '../views/issue.js';
import { issuesMessage } from '../views/issues.js';
import { LegacyView } from './legacy-view.js';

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

const isCompact = () => window.innerWidth <= TAB_COMPACT_PX;

export class TabLayout {
  /** @param {object} ctx  @param {{ doc?: Document, screens?: object, readConnections?: () => Promise<object> }} [o]
   *  doc/screens/readConnections — подмена в тестах */
  constructor(ctx, { doc = document, screens = SCREENS, readConnections = () => request(REQ.connectionsList) } = {}) {
    this.ctx = ctx;
    this.doc = doc;
    this.screens = screens;
    this.readConnections = readConnections;
    this.outlets = createOutlets(doc, ['header', 'banner', 'main', 'side']);
    this.header = showHeader(this.outlets, ctx, () => this.drawerToggle());
    // Для какого подключения нарисован список слева: список перерисовывается только при смене подключения.
    this.sideConnId = null;
    // Маркер и tab.show приходят парой на один tab.open — по очереди, второй то же самое уже не перерисует.
    this.showQueue = Promise.resolve();
  }

  /** Единственная точка смены экрана: резолвится, когда экран показан (или вытеснен более новым). */
  show() {
    const main = this.outlets.main;
    const view = (self) => this.mainView(self);
    return main.show(LegacyView, this.ctx, { view, keep: keepOf(main) }).ready;
  }

  setDrawer(open) {
    this.doc.body.classList.toggle('drawer-open', open && isCompact());
  }

  // Без выбранной issue справа только подсказка — в узком табе список сразу открыт.
  autoDrawer() {
    this.setDrawer(router.current.name === 'issues' && this.sideConnId !== null);
  }

  syncCompact() {
    const body = this.doc.body;
    if (body.classList.contains('compact') === isCompact()) {
      return;
    }
    // Смена режима — без анимации drawer'а (иначе он «уезжает» при каждом сужении окна).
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

  markSelected(id) {
    state.selectedId = id;
    for (const row of this.outlets.side.el.querySelectorAll('.issue')) {
      row.classList.toggle('selected', row.dataset.id === id);
    }
  }

  pickIssueHint() {
    return h('div', { class: 'view' }, issuesMessage('list', t('tab.pickIssue'), t('tab.pickIssueHint')));
  }

  /** Вьюха main: подключение → список слева (при смене) → экран маршрута. Устаревший вызов (self.destroyed) — null. */
  async mainView(self) {
    const { side } = this.outlets;
    const data = await this.readConnections().catch(() => null);
    if (self.destroyed) {
      return null;
    }
    const conn = data && pickConn(data);
    let node;
    if (!conn) {
      // Нет подключения или список не прочитан: экран подключений во всю ширину (ошибку и «Повторить» рисует он сам).
      this.sideConnId = null;
      side.clear();
      this.doc.body.classList.add('no-side');
      router.replace('connections');
      node = await this.screens.connections(data ?? undefined);
    } else {
      if (this.sideConnId !== conn.id || !side.el.querySelector('.issues-view')) {
        state.backScroll = null; // прокрутка «Назад» — для main сайдбара; в табе список не уходит со страницы
        const list = side.show(LegacyView, this.ctx, { view: () => this.screens.issues(), keep: keepOf(side) });
        await list.ready;
        if (self.destroyed) {
          return null;
        }
        this.sideConnId = conn.id;
        this.doc.body.classList.remove('no-side');
      }
      // Карточка осталась от прежнего подключения (issue другой org) — закрыть.
      if (router.current.name === 'issue' && card.connId !== conn.id) {
        router.replace('issues');
      }
      const name = router.current.name;
      node =
        name === 'connections'
          ? await this.screens.connections(data)
          : name === 'issue'
            ? await this.screens.issue()
            : null;
      if (router.current.name !== name || !node) {
        this.markSelected(null);
        node = this.pickIssueHint();
      }
    }
    if (self.destroyed) {
      return null;
    }
    this.header.redraw();
    this.autoDrawer();
    return node;
  }

  enqueue(target) {
    this.showQueue = this.showQueue.then(() => this.showTarget(target)).catch(() => {});
    return this.showQueue;
  }

  /** Открыть в табе { connectionId, issueId } из маркера/tab.open — это всегда действие пользователя (ORC-6). */
  async showTarget({ connectionId, issueId }) {
    const switchConn = connectionId && connectionId !== state.conn?.id;
    if (switchConn) {
      state.pinnedId = connectionId;
    }
    if (switchConn || !this.sideConnId) {
      await router.render();
    }
    // Подключения из маркера уже нет (подставлено активное) — его issue из другой org не открываем.
    if (!issueId || !iss.connId || (connectionId && connectionId !== iss.connId)) {
      return;
    }
    this.markSelected(issueId);
    if (router.current.name === 'issue' && router.current.params.id === issueId && card.connId === iss.connId) {
      this.setDrawer(false);
      return;
    }
    openIssue(issueId);
  }

  /** Вход таба (app.js при IN_TAB): старт из маркера, затем его изменения и tab.show. */
  async start() {
    state.pinConn = true;
    this.syncCompact();
    window.addEventListener('resize', () => this.syncCompact());
    this.doc.getElementById('drawer-backdrop')?.addEventListener('click', () => this.setDrawer(false));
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
    this.doc.addEventListener('visibilitychange', () => !this.doc.hidden && readOwnWs());
    window.orca.plugin?.on?.(EV_TAB_SHOW, (p) => {
      const target = tabShowTarget(p, ownWs);
      if (target) {
        this.enqueue(target);
      }
    });
    let last = docText(await window.orca.document.get().catch(() => null));
    const start = parseMarker(last);
    state.pinnedId = start.connectionId;
    this.enqueue(start);
    // onDidChange сначала повторяет текущий документ — его уже показали.
    window.orca.document.onDidChange?.((doc) => {
      const text = docText(doc);
      if (text !== last) {
        last = text;
        this.enqueue(parseMarker(text));
      }
    });
  }
}
