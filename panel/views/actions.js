import { t } from '../i18n.js';
import { Component } from '../../kit/panel/component.js';
import { h, icon } from '../core/dom.js';
import { confirmBox, menu, toast } from '../core/overlays.js';
import { keys } from '../core/queries.js';
import { can, scopeHint } from '../core/scopes.js';
import { iss, state } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { errCode, errText } from '../core/errors.js';
import { openInSentry } from '../core/external.js';
import { LIST_TIMEOUT_MS, issueRow } from './issues.js';

// EV_ISSUES_CHANGED: `{ ids, connectionId }` — после PUT (здесь); `{ fresh, checkedAt }` — поллер ORC-8 (notify-bar).

// Строке списка из ответа берём только поля, которые меняют действия: в issues.get нет level/stats строки.
const ACTION_FIELDS = ['status', 'substatus', 'assignedTo', 'isBookmarked', 'hasSeen'];

// issues.changed от собственного PUT не перечитывает строки: иначе Resolve сразу убрал бы строку из is:unresolved.
const OWN_UPDATE_TTL_MS = 60000;

const MAX_CHANGED_READBACK = 10;

const ownUpdates = new Map(); // id → до какого момента событие считать своим

// Пока по id идёт действие, новые над ним не принимаются: двойной клик по Resolve иначе послал бы и Unresolve
// (кнопка на том же месте синхронно перерисовывается).
const pendingAct = new Set();

const isBusy = (id) => pendingAct.has(id);

// Мост до ORC-29: строки списка живут в iss.items, карточка — в кеше query-core. Действие из любого из двух мест
// меняет оба; kit передаёт app.js. Мутация и перечитывание идут через него, а не через request.
let kit = null;
export const bindKit = (queryKit) => {
  kit = queryKit;
};

/** Строки списка для подключения (данные кеша карточки правятся через kit.set по ключу). */
const listRows = (id, connectionId) => (iss.connId === connectionId ? iss.items.filter((i) => i.id === id) : []);

/** Есть ли у issue копия в панели: строка списка или запись кеша карточки. */
const hasCopies = (id, connectionId) =>
  listRows(id, connectionId).length > 0 || kit?.get(keys.issue(connectionId, id)) !== undefined;

// Bookmark, Mark as seen и «Мне» — per-user: у integration/org-токена Sentry их не хранит (research §2, ADR 0006).
const perUserToken = (conn) => conn?.tokenKind !== 'integration' && conn?.tokenKind !== 'org';

const isTimeout = (e) => errCode(e) === 'timeout' || e?.code === 'timeout' || /timed? ?out/i.test(e?.message || '');

// Строки списка — DOM-узлы: карточка перерисовывается сама, по подписке на кеш.
function rerenderIssues(ids) {
  for (const row of document.querySelectorAll('.issue')) {
    const it = ids.includes(row.dataset.id) && iss.items.find((i) => i.id === row.dataset.id);
    if (it) {
      row.replaceWith(issueRow(it));
    }
  }
}

// Как Sentry выставляет substatus сам: unresolve → ongoing, архив на срок → until condition met.
function optimisticFields(patch, assignee) {
  const out = {};
  if (patch.status) {
    out.status = patch.status;
    out.substatus =
      patch.substatus ??
      (patch.status === 'unresolved' ? 'ongoing' : patch.status === 'ignored' ? 'archived_until_condition_met' : null);
  }
  if ('assignedTo' in patch) {
    out.assignedTo = assignee ?? null;
  }
  for (const k of ['isBookmarked', 'hasSeen']) {
    if (k in patch) {
      out[k] = patch[k];
    }
  }
  return out;
}

/** Ответ Sentry в строку списка; кеш карточки обновляет вызывающий (kit.set / kit.fetch). */
function applyFresh(fresh, connectionId) {
  for (const row of listRows(fresh.id, connectionId)) {
    for (const k of ACTION_FIELDS) {
      row[k] = fresh[k];
    }
  }
}

// Чтение issue для перечитывания: без повторов (глобальная политика ждала бы ещё до 40 с при заблокированных кнопках);
// ответ кладётся в кеш карточки сам.
const readIssue = (connectionId, id) =>
  kit.client.fetchQuery({ queryKey: keys.issue(connectionId, id), staleTime: 0, retry: false });

// Таймаут не значит «не применилось»: PUT мог дойти до Sentry — вместо отката перечитываем фактическое состояние.
async function rereadIssues(ids, connectionId) {
  const res = await Promise.allSettled(ids.map((id) => readIssue(connectionId, id)));
  if (state.conn?.id !== connectionId) {
    return;
  }
  for (const r of res) {
    if (r.status === 'fulfilled' && r.value?.id) {
      applyFresh(r.value, connectionId);
    }
  }
}

/**
 * Оптимистично меняет строку списка и кеш карточки, шлёт issues.update (мутация kit, meta.ids — «занят» для кнопок);
 * ошибка — откат и тост. connectionId фиксируется при рисовании кнопки/меню: сменили подключение, пока открыт confirm
 * или меню, — ничего не шлём.
 */
async function updateIssues(ids, patch, { connectionId, done, assignee } = {}) {
  if (!connectionId || state.conn?.id !== connectionId || ids.some(isBusy)) {
    return;
  }
  const fields = optimisticFields(patch, assignee);
  const snapshots = [];
  for (const id of ids) {
    pendingAct.add(id);
    ownUpdates.set(id, Date.now() + OWN_UPDATE_TTL_MS);
    for (const row of listRows(id, connectionId)) {
      snapshots.push([row, Object.fromEntries(ACTION_FIELDS.map((k) => [k, row[k]]))]);
      Object.assign(row, fields);
    }
  }
  rerenderIssues(ids);
  const sameConn = () => state.conn?.id === connectionId;
  const mutation = kit.mutation({
    name: REQ.issuesUpdate,
    meta: { ids },
    // Идущее перечитывание не должно затереть оптимистичное состояние (первая загрузка без данных — не трогаем: после
    // отмены она не перезапустилась бы); возврат — снимок для отката.
    onMutate: async (_vars, k) => {
      const issueKeys = ids.map((id) => keys.issue(connectionId, id));
      await k.cancel(...issueKeys.filter((key) => k.get(key) !== undefined));
      const before = issueKeys.map((key) => [key, k.get(key)]);
      for (const key of issueKeys) {
        k.set(key, (old) => ({ ...old, ...fields }));
      }
      return before;
    },
    onSuccess: (r, _vars, _before, k) => {
      for (const fresh of r?.updated || []) {
        k.set(keys.issue(connectionId, fresh.id), () => fresh);
      }
    },
    onError: async (e, _vars, before, k) => {
      if (isTimeout(e)) {
        // Мутация остаётся pending на время перечитывания: кнопки карточки заблокированы, а после — пересчитаны.
        await rereadIssues(ids, connectionId);
        return;
      }
      for (const [key, old] of before ?? []) {
        k.set(key, () => old);
      }
    },
  });
  try {
    const r = await mutation.mutate({ connectionId, ids, patch });
    for (const fresh of r?.updated || []) {
      applyFresh(fresh, connectionId);
    }
    toast(done);
  } catch (e) {
    if (isTimeout(e)) {
      toast(t('actions.timeoutRechecked'), 'error');
    } else {
      if (sameConn()) {
        for (const [row, before] of snapshots) {
          Object.assign(row, before);
        }
      }
      // 403 на PUT — почти всегда нет event:write (снимок scopes мог устареть, ADR 0006): подсказываем, что выдать.
      const forbidden = e?.status === 403 || errCode(e) === 'sentry_forbidden';
      toast(forbidden ? `${errText(e)}. ${scopeHint('event:write')}` : errText(e), 'error');
    }
  } finally {
    for (const id of ids) {
      pendingAct.delete(id);
    }
    mutation.destroy();
  }
  rerenderIssues(ids);
}

const ARCHIVE_FOR = [
  [60, 'actions.archiveForHours', 1],
  [1440, 'actions.archiveForHours', 24],
  [10080, 'actions.archiveForDays', 7],
];

/**
 * Именованные действия (контракт ORC-7): единственное место, где собирается patch для issues.update.
 * actions.<name>(ids, arg, connectionId) — connectionId подключения, на котором нарисованы кнопка или меню.
 */
export const actions = {
  resolve: (ids, _arg, connectionId) =>
    updateIssues(ids, { status: 'resolved' }, { connectionId, done: t('actions.done.resolved') }),
  resolveNextRelease: (ids, _arg, connectionId) =>
    updateIssues(
      ids,
      { status: 'resolved', statusDetails: { inNextRelease: true } },
      { connectionId, done: t('actions.done.resolvedNextRelease') },
    ),
  archiveUntilEscalating: (ids, _arg, connectionId) =>
    updateIssues(
      ids,
      { status: 'ignored', substatus: 'archived_until_escalating' },
      { connectionId, done: t('actions.done.archived') },
    ),
  archiveForever: async (ids, _arg, connectionId) => {
    const ok = await confirmBox(
      t('actions.archiveForeverTitle'),
      t('actions.archiveForeverText'),
      t('actions.archiveForeverOk'),
      true,
    );
    if (ok) {
      await updateIssues(
        ids,
        { status: 'ignored', substatus: 'archived_forever' },
        { connectionId, done: t('actions.done.archived') },
      );
    }
  },
  archiveFor: (ids, minutes, connectionId) =>
    updateIssues(
      ids,
      { status: 'ignored', statusDetails: { ignoreDuration: minutes } },
      { connectionId, done: t('actions.done.archived') },
    ),
  unresolve: (ids, _arg, connectionId) =>
    updateIssues(ids, { status: 'unresolved' }, { connectionId, done: t('actions.done.unresolved') }),
  // actor: { type: 'user'|'team', id, name } | null — снять назначение.
  assign: (ids, actor, connectionId) =>
    updateIssues(
      ids,
      { assignedTo: actor ? `${actor.type}:${actor.id}` : '' },
      {
        connectionId,
        assignee: actor,
        done: actor ? t('actions.done.assigned', { name: actor.name }) : t('actions.done.unassigned'),
      },
    ),
  bookmark: (ids, on, connectionId) =>
    updateIssues(
      ids,
      { isBookmarked: on },
      { connectionId, done: on ? t('actions.done.bookmarked') : t('actions.done.unbookmarked') },
    ),
  markSeen: (ids, _arg, connectionId) =>
    updateIssues(ids, { hasSeen: true }, { connectionId, done: t('actions.done.seen') }),
};

/** Неактивность по scopes (can() из ORC-10): null — не проверено, действие разрешено; 403 всё равно ловим. */
const deniedBy = (scope) => (can(state.conn, scope) === false ? { disabled: true, title: scopeHint(scope) } : {});

function archiveItems(ids, connectionId) {
  return [
    {
      label: t('actions.archiveUntilEscalating'),
      onClick: () => actions.archiveUntilEscalating(ids, null, connectionId),
    },
    ...ARCHIVE_FOR.map(([minutes, key, count]) => ({
      label: t(key, { count }),
      onClick: () => actions.archiveFor(ids, minutes, connectionId),
    })),
    '-',
    {
      label: t('actions.archiveForever'),
      danger: true,
      onClick: () => actions.archiveForever(ids, null, connectionId),
    },
  ];
}

/** Контекстное меню строки (ПКМ и «⋯»); подменю Archive и Assign открываются на месте того же якоря. */
export function issueMenu(anchor, it) {
  const ids = [it.id];
  const conn = state.conn;
  const connectionId = conn?.id;
  const run = (name, arg) => () => actions[name](ids, arg, connectionId);
  // Пока по issue идёт действие — пункты неактивны (без подсказки scopes: дело не в правах).
  const w = isBusy(it.id) ? { disabled: true } : deniedBy('event:write');
  const open = it.status === 'unresolved';
  const perUser = perUserToken(conn);
  menu(anchor, [
    it.status !== 'resolved' && { label: t('actions.resolve'), icon: 'check', ...w, onClick: run('resolve') },
    it.status !== 'resolved' && { label: t('actions.resolveNextRelease'), ...w, onClick: run('resolveNextRelease') },
    open && {
      label: t('actions.archive'),
      icon: 'archive',
      hint: '›',
      ...w,
      onClick: () => menu(anchor, archiveItems(ids, connectionId)),
    },
    !open && { label: t('actions.unresolve'), icon: 'undo', ...w, onClick: run('unresolve') },
    '-',
    { label: t('actions.assign'), icon: 'user', hint: '›', ...w, onClick: () => assignMenu(anchor, it) },
    perUser && {
      label: it.isBookmarked ? t('actions.unbookmark') : t('actions.bookmark'),
      icon: 'bookmark',
      ...w,
      onClick: run('bookmark', !it.isBookmarked),
    },
    perUser && !it.hasSeen && { label: t('actions.markSeen'), icon: 'eye', ...w, onClick: run('markSeen') },
    '-',
    { label: t('common.openInSentry'), icon: 'external', onClick: () => openInSentry(it.permalink) },
  ]);
}

/** Assign: «Мне» (если users.me не null), «Снять», участники с поиском, команды. Справочники кэширует воркер. */
async function assignMenu(anchor, it) {
  const conn = state.conn;
  const connectionId = conn?.id;
  const loading = menu(anchor, [{ label: t('actions.loading'), disabled: true }]);
  const ask = (name, scope) =>
    can(conn, scope) === false ? Promise.resolve(null) : request(name, { connectionId }, LIST_TIMEOUT_MS);
  // users/me знает только personal token (ADR 0006): у integration/org-токена «Мне» не спрашиваем вовсе.
  const [members, teams, me] = await Promise.allSettled([
    ask(REQ.membersList, 'member:read'),
    ask(REQ.teamsList, 'team:read'),
    perUserToken(conn) ? request(REQ.usersMe, { connectionId }, LIST_TIMEOUT_MS) : Promise.resolve(null),
  ]);
  // Меню закрыли, пока грузились справочники, или сменилось подключение — не открывать заново.
  if (!loading.isConnected || state.conn?.id !== connectionId) {
    return;
  }
  const ids = [it.id];
  const cur = it.assignedTo;
  const isCur = (type, id) => cur?.type === type && cur.id === id;
  const assignTo = (actor) => () => actions.assign(ids, actor, connectionId);
  const group = (header, scope, res, toItem) => {
    if (can(conn, scope) === false) {
      return [{ header }, { label: t('actions.noAccess'), disabled: true, title: scopeHint(scope) }];
    }
    if (res.status === 'rejected') {
      return [{ header }, { label: errText(res.reason), disabled: true, title: errText(res.reason) }];
    }
    const list = res.value || [];
    return [{ header }, ...(list.length ? list.map(toItem) : [{ label: t('actions.nobody'), disabled: true }])];
  };
  const meUser = me.status === 'fulfilled' && me.value;
  menu(
    anchor,
    [
      meUser && {
        label: t('actions.assignMe'),
        icon: 'user',
        disabled: isCur('user', meUser.id),
        search: `${t('actions.assignMe')} ${meUser.name}`,
        onClick: assignTo({ type: 'user', id: meUser.id, name: meUser.name }),
      },
      cur && { label: t('actions.unassign'), icon: 'close', onClick: assignTo(null) },
      ...group(t('actions.members'), 'member:read', members, (m) => ({
        label: m.name || m.email,
        title: m.email,
        search: `${m.name} ${m.email}`,
        disabled: isCur('user', m.userId),
        onClick: assignTo({ type: 'user', id: m.userId, name: m.name || m.email }),
      })),
      ...group(t('actions.teams'), 'team:read', teams, (tm) => ({
        label: `#${tm.slug}`,
        title: tm.name,
        search: `${tm.slug} ${tm.name}`,
        disabled: isCur('team', tm.id),
        onClick: assignTo({ type: 'team', id: tm.id, name: tm.slug }),
      })),
    ],
    { search: t('actions.searchPeople') },
  );
}

/**
 * Кнопки действий в карточке: Resolve/Unresolve, Archive, Assign, «⋯». props: { issue, connectionId }.
 * «Занят» — мутация issues.update с meta.ids (kit.mutating): кнопки гаснут на месте, шапку карточки не перерисовываем.
 */
export class CardActions extends Component {
  render() {
    const it = this.props.issue;
    const { connectionId } = this.props;
    const ids = [it.id];
    const denied = deniedBy('event:write');
    // locked — кнопка недоступна по правам независимо от «занят».
    this.buttons = [];
    const track = (el, locked) => {
      this.buttons.push([el, locked]);
      return el;
    };
    const btn = (label, iconName, onClick, extra = {}) =>
      track(
        h(
          'button',
          { class: 'btn sm', type: 'button', ...denied, ...extra, onClick: (e) => onClick(e.currentTarget) },
          icon(iconName, 13),
          label,
        ),
        !!denied.disabled,
      );
    const open = it.status === 'unresolved';
    const more = track(
      h(
        'button',
        {
          class: 'icon-btn',
          type: 'button',
          title: t('common.actions'),
          'aria-label': t('common.actions'),
          'aria-haspopup': 'menu',
          onClick: (e) => issueMenu(e.currentTarget, it),
        },
        icon('more', 14),
      ),
      false,
    );
    const root = h(
      'div',
      { class: 'card-actions' },
      open
        ? [
            btn(t('actions.resolve'), 'check', () => actions.resolve(ids, null, connectionId)),
            btn(t('actions.archive'), 'archive', (el) => menu(el, archiveItems(ids, connectionId)), {
              'aria-haspopup': 'menu',
            }),
          ]
        : btn(t('actions.unresolve'), 'undo', () => actions.unresolve(ids, null, connectionId)),
      btn(t('actions.assign'), 'user', (el) => assignMenu(el, it), { 'aria-haspopup': 'menu' }),
      more,
    );
    this.setBusy(isBusy(it.id));
    return root;
  }

  mounted() {
    const id = this.props.issue.id;
    this.track(
      this.ctx.query.mutating({ name: REQ.issuesUpdate, match: (m) => m.ids?.includes(id) }, (n) =>
        this.setBusy(n > 0),
      ),
    );
  }

  setBusy(busy) {
    for (const [el, locked] of this.buttons) {
      el.disabled = busy || locked;
    }
  }
}

/** issues.changed { ids, connectionId } из другой панели (сайдбар ↔ таб) — перечитать затронутые строки и карточку. */
export async function refreshChanged(ids, connectionId) {
  if (!connectionId || state.conn?.id !== connectionId) {
    return;
  }
  const now = Date.now();
  const foreign = ids.filter((id) => {
    const own = ownUpdates.get(id);
    if (own) {
      ownUpdates.delete(id);
    }
    return !(own > now) && !isBusy(id) && hasCopies(id, connectionId);
  });
  // Ответ ложится в кеш карточки — она перерисуется своей подпиской.
  const res = await Promise.allSettled(foreign.slice(0, MAX_CHANGED_READBACK).map((id) => readIssue(connectionId, id)));
  if (state.conn?.id !== connectionId) {
    return;
  }
  for (const r of res) {
    if (r.status === 'fulfilled' && r.value?.id && !isBusy(r.value.id)) {
      applyFresh(r.value, connectionId);
    }
  }
  rerenderIssues(foreign);
}
