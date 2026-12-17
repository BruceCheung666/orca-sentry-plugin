import { t } from '../i18n.js';
import { h, icon } from '../core/dom.js';
import { confirmBox, menu, toast } from '../core/overlays.js';
import { can, scopeHint } from '../core/scopes.js';
import { card, iss, state } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { errCode, errText } from '../core/errors.js';
import { openInSentry } from '../core/external.js';
import { router } from '../core/router.js';
import { CARD_TIMEOUT_MS, renderCardHead } from './issue.js';
import { LIST_TIMEOUT_MS, issueRow } from './issues.js';

// EV_ISSUES_CHANGED: `{ ids, connectionId }` — после PUT (здесь); `{ fresh, checkedAt }` — поллер ORC-8 (notify-bar).
const UPDATE_TIMEOUT_MS = 40000; // PUT + перечитывание issues — запросы к Sentry по 15 с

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

/** Копии issue в панели для подключения: строка списка и открытая карточка (каждая — своего подключения). */
const issueCopies = (id, connectionId) =>
  [
    iss.connId === connectionId && iss.items.find((i) => i.id === id),
    card.connId === connectionId && card.issue?.id === id && card.issue,
  ].filter(Boolean);

// Bookmark, Mark as seen и «Мне» — per-user: у integration/org-токена Sentry их не хранит (research §2, ADR 0006).
const perUserToken = (conn) => conn?.tokenKind !== 'integration' && conn?.tokenKind !== 'org';

const isTimeout = (e) => errCode(e) === 'timeout' || e?.code === 'timeout' || /timed? ?out/i.test(e?.message || '');

function rerenderIssues(ids) {
  for (const row of document.querySelectorAll('.issue')) {
    const it = ids.includes(row.dataset.id) && iss.items.find((i) => i.id === row.dataset.id);
    if (it) {
      row.replaceWith(issueRow(it));
    }
  }
  if (router.current.name === 'issue' && ids.includes(card.issue?.id)) {
    renderCardHead();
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

function applyFresh(fresh, connectionId) {
  const row = iss.connId === connectionId && iss.items.find((i) => i.id === fresh.id);
  if (row) {
    for (const k of ACTION_FIELDS) {
      row[k] = fresh[k];
    }
  }
  if (card.connId === connectionId && card.issue?.id === fresh.id) {
    card.issue = fresh;
  }
}

// Таймаут не значит «не применилось»: PUT мог дойти до Sentry — вместо отката перечитываем фактическое состояние.
async function rereadIssues(ids, connectionId) {
  const res = await Promise.allSettled(ids.map((id) => request(REQ.issuesGet, { connectionId, id }, CARD_TIMEOUT_MS)));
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
 * Оптимистично меняет строку и карточку, шлёт issues.update; ошибка — откат и тост. connectionId фиксируется при
 * рисовании кнопки/меню: сменили подключение, пока открыт confirm или меню, — ничего не шлём.
 */
async function updateIssues(ids, patch, { connectionId, done, assignee } = {}) {
  if (!connectionId || state.conn?.id !== connectionId || ids.some(isBusy)) {
    return;
  }
  const snapshots = [];
  for (const id of ids) {
    pendingAct.add(id);
    ownUpdates.set(id, Date.now() + OWN_UPDATE_TTL_MS);
    for (const copy of issueCopies(id, connectionId)) {
      snapshots.push([copy, Object.fromEntries(ACTION_FIELDS.map((k) => [k, copy[k]]))]);
      Object.assign(copy, optimisticFields(patch, assignee));
    }
  }
  rerenderIssues(ids);
  const sameConn = () => state.conn?.id === connectionId;
  try {
    const r = await request(REQ.issuesUpdate, { connectionId, ids, patch }, UPDATE_TIMEOUT_MS);
    if (sameConn()) {
      for (const fresh of r?.updated || []) {
        applyFresh(fresh, connectionId);
      }
    }
    toast(done);
  } catch (e) {
    if (isTimeout(e)) {
      toast(t('actions.timeoutRechecked'), 'error');
      await rereadIssues(ids, connectionId);
    } else {
      if (sameConn()) {
        for (const [copy, before] of snapshots) {
          Object.assign(copy, before);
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

/** Кнопки действий в карточке: Resolve/Unresolve, Archive, Assign, «⋯». */
export function cardActions(it) {
  const ids = [it.id];
  const connectionId = card.connId;
  const busy = isBusy(it.id);
  const w = busy ? { disabled: true } : deniedBy('event:write');
  const btn = (label, iconName, onClick, extra = {}) =>
    h(
      'button',
      { class: 'btn sm', type: 'button', ...w, ...extra, onClick: (e) => onClick(e.currentTarget) },
      icon(iconName, 13),
      label,
    );
  const open = it.status === 'unresolved';
  return h(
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
    h(
      'button',
      {
        class: 'icon-btn',
        type: 'button',
        disabled: busy,
        title: t('common.actions'),
        'aria-label': t('common.actions'),
        'aria-haspopup': 'menu',
        onClick: (e) => issueMenu(e.currentTarget, it),
      },
      icon('more', 14),
    ),
  );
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
    return !(own > now) && issueCopies(id, connectionId).length > 0;
  });
  const res = await Promise.allSettled(
    foreign.slice(0, MAX_CHANGED_READBACK).map((id) => request(REQ.issuesGet, { connectionId, id }, CARD_TIMEOUT_MS)),
  );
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
