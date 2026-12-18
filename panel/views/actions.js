import { t } from '../i18n.js';
import { Component } from '../../kit/panel/component.js';
import { h, icon } from '../core/dom.js';
import { confirmBox, menu, toast } from '../core/overlays.js';
import { LIST_TIMEOUT_MS, keys, linkSets, listItems, mapListRows, splitSkipped } from '../core/queries.js';
import { can, scopeHint } from '../core/scopes.js';
import { currentConn } from '../core/conn.js';
import { REQ, request } from '../core/transport.js';
import { errCode, errText } from '../core/errors.js';
import { openInSentry } from '../core/external.js';
import { FixButton } from './fix.js';

// EV_ISSUES_CHANGED: `{ ids, connectionId }` — after a PUT (here); `{ fresh, checkedAt }` — the ORC-8 poller (notify-bar).

// From the response, a list row only takes the fields that actions change: issues.get has no level/stats of the row.
const ACTION_FIELDS = ['status', 'substatus', 'assignedTo', 'isBookmarked', 'hasSeen'];

// issues.changed from our own PUT does not re-read rows: otherwise Resolve would immediately drop the row from is:unresolved.
const OWN_UPDATE_TTL_MS = 60000;

const MAX_CHANGED_READBACK = 10;

const LINKS_STALE_MS = 15000;

// How long the "Undo" button stays in the toast.
const UNDO_TOAST_MS = 7000;

const ownUpdates = new Map(); // id → until when the event counts as ours

// While an action is in flight for an id, new ones on it are rejected: a double click on Resolve would otherwise send Unresolve too
// (the button in the same place is re-rendered synchronously).
const pendingAct = new Set();

const isBusy = (id) => pendingAct.has(id);

// List rows and the card are query-core cache data: an action patches both copies via kit.set, and the observers
// (IssueList, IssueCard) re-render themselves.
const listPrefix = keys.issuesOf;

/** Issue action fields → list row: issues.get has no level/stats of the row, so we leave them alone. */
const actionFields = (it) => Object.fromEntries(ACTION_FIELDS.map((k) => [k, it[k]]));

/** Patches the connection's list rows: patches — Map id → fields; rows without a patch stay the same objects. */
// The list load time is preserved (updatedAt): a cache patch is not a load, it does not refresh the list for the focus refresh
// and must not count as a fresh load ("N new" only clears on a real request).
function patchRows(kit, connectionId, patches) {
  if (patches.size === 0) {
    return;
  }
  const fn = (row) => (patches.has(row.id) ? { ...row, ...patches.get(row.id) } : row);
  for (const [queryKey, old] of kit.client.getQueriesData({ queryKey: listPrefix(connectionId) })) {
    if (old !== undefined) {
      const updatedAt = kit.client.getQueryState(queryKey)?.dataUpdatedAt;
      kit.client.setQueryData(queryKey, mapListRows(old, fn), { updatedAt });
    }
  }
}

/** Issue rows in all of the connection's cached lists (entries without data are skipped). */
const cachedRows = (kit, connectionId, ids) =>
  kit.client
    .getQueriesData({ queryKey: listPrefix(connectionId) })
    .flatMap(([, data]) => listItems(data))
    .filter((row) => ids.includes(row.id));

/** Whether the issue has a copy in the panel: a list row or a card cache entry. */
const hasCopies = (kit, id, connectionId) =>
  kit.get(keys.issue(connectionId, id)) !== undefined || cachedRows(kit, connectionId, [id]).length > 0;

// Bookmark, Mark as seen and "Me" are per-user: Sentry does not store them for an integration/org token (research §2, ADR 0006).
const perUserToken = (conn) => conn?.tokenKind !== 'integration' && conn?.tokenKind !== 'org';

const isTimeout = (e) => errCode(e) === 'timeout' || e?.code === 'timeout' || /timed? ?out/i.test(e?.message || '');

// How Sentry sets substatus itself: unresolve → ongoing, archive for a duration → until condition met.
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

/** Sentry responses (issues.get / issues.update) → list rows: only the action fields are replaced. */
const freshPatches = (issues) => new Map(issues.filter((f) => f?.id).map((f) => [f.id, actionFields(f)]));

// Reading an issue for a re-read: no retries (the global policy would wait up to 40 s more with the buttons locked);
// the response goes into the card cache by itself.
const readIssue = (kit, connectionId, id) =>
  kit.client.fetchQuery({ queryKey: keys.issue(connectionId, id), staleTime: 0, retry: false });

// A timeout does not mean "not applied": the PUT may have reached Sentry — instead of rolling back, re-read the actual state.
async function rereadIssues(kit, ids, connectionId) {
  const res = await Promise.allSettled(ids.map((id) => readIssue(kit, connectionId, id)));
  patchRows(kit, connectionId, freshPatches(res.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))));
}

// The fields an action touched, as a comparable value (assignedTo by actor identity: the name may differ between copies).
const comparable = (copy, fieldKeys) =>
  copy &&
  Object.fromEntries(
    fieldKeys.map((k) => [
      k,
      k === 'assignedTo'
        ? copy.assignedTo
          ? `${copy.assignedTo.type}:${copy.assignedTo.id}`
          : null
        : (copy[k] ?? null),
    ]),
  );

const sameState = (applied, copy) =>
  !!copy && JSON.stringify(applied) === JSON.stringify(comparable(copy, Object.keys(applied)));

/**
 * The success toast, with "Undo" when there is an inverse. What the action left in the cache is remembered (fieldKeys): Undo is
 * sent only while the issues are still in exactly this state.
 */
function offerUndo(ctx, { ids, connectionId, fieldKeys, done, undo }) {
  const kit = ctx.query;
  const applied = ids.map((id) => comparable(priorFields(kit, connectionId, id), fieldKeys));
  const undoRun = () => {
    const unchanged = ids.every((id, i) => applied[i] && sameState(applied[i], priorFields(kit, connectionId, id)));
    if (!unchanged || ids.some(isBusy) || currentConn(ctx)?.id !== connectionId) {
      toast(t('actions.undoUnavailable'), 'warn');
      return;
    }
    return updateIssues(ctx, ids, undo.patch, {
      connectionId,
      assignee: undo.assignee,
      done: t('actions.done.undone'),
      resync: true,
    });
  };
  toast(done, 'ok', undo ? UNDO_TOAST_MS : undefined, undo && { label: t('actions.undo'), run: undoRun });
}

/**
 * The worker resolved the issue after a merge (merge.resolve): put its fresh state into the card and the list rows, then show the
 * usual toast with the same Undo as Resolve (back to unresolved, through issues.update). `issue` is the worker's re-read.
 */
export function afterMergeResolve(ctx, { issue, connectionId, done }) {
  const kit = ctx.query;
  if (issue?.id) {
    // Seeded even without an open card: Undo compares against the cached state and needs a copy to compare with.
    kit.client.setQueryData(keys.issue(connectionId, issue.id), issue);
    patchRows(kit, connectionId, freshPatches([issue]));
    offerUndo(ctx, {
      ids: [issue.id],
      connectionId,
      fieldKeys: Object.keys(optimisticFields({ status: 'resolved' })),
      done,
      undo: UNDO_TO_UNRESOLVED,
    });
  } else {
    toast(done, 'ok');
  }
}

/**
 * Optimistically changes the list rows and the card cache, sends issues.update (a kit mutation, meta.ids — "busy" for the buttons);
 * on error — rollback and a toast. connectionId is fixed when the button/menu is drawn: if the connection changed while a
 * confirm or menu was open, nothing is sent.
 * undo — the inverse { patch, assignee } for the toast's "Undo" button (taken from the cache before the optimistic edit);
 * resync — an Undo run: after a failed request the issues are re-read from Sentry (the rollback alone only restores the cache).
 */
async function updateIssues(ctx, ids, patch, { connectionId, done, assignee, undo, resync } = {}) {
  if (!connectionId || currentConn(ctx)?.id !== connectionId || ids.some(isBusy)) {
    return;
  }
  const kit = ctx.query;
  const fields = optimisticFields(patch, assignee);
  for (const id of ids) {
    pendingAct.add(id);
    ownUpdates.set(id, Date.now() + OWN_UPDATE_TTL_MS);
  }
  const mutation = kit.mutation({
    name: REQ.issuesUpdate,
    meta: { ids },
    // An in-flight re-read must not overwrite the optimistic state (a first load without data is left alone: after
    // cancelling it would not restart); returns snapshots of cards and rows for the rollback.
    onMutate: async (_vars, k) => {
      const issueKeys = ids.map((id) => keys.issue(connectionId, id));
      const loadedLists = k.client
        .getQueriesData({ queryKey: listPrefix(connectionId) })
        .filter(([, data]) => data !== undefined)
        .map(([key]) => key);
      await k.cancel(...issueKeys.filter((key) => k.get(key) !== undefined), ...loadedLists);
      const cards = issueKeys.map((key) => [key, k.get(key)]);
      const rows = new Map(cachedRows(k, connectionId, ids).map((row) => [row.id, actionFields(row)]));
      for (const key of issueKeys) {
        k.set(key, (old) => ({ ...old, ...fields }));
      }
      patchRows(k, connectionId, new Map(ids.map((id) => [id, fields])));
      return { cards, rows };
    },
    onSuccess: (r, _vars, _before, k) => {
      const updated = r?.updated || [];
      for (const fresh of updated) {
        k.set(keys.issue(connectionId, fresh.id), () => fresh);
      }
      patchRows(k, connectionId, freshPatches(updated));
    },
    onError: async (e, _vars, before, k) => {
      if (isTimeout(e)) {
        // The mutation stays pending during the re-read: the card buttons are locked, and recalculated afterwards.
        await rereadIssues(k, ids, connectionId);
        return;
      }
      for (const [key, old] of before?.cards ?? []) {
        k.set(key, () => old);
      }
      patchRows(k, connectionId, before?.rows ?? new Map());
    },
  });
  try {
    await mutation.mutate({ connectionId, ids, patch });
    offerUndo(ctx, { ids, connectionId, fieldKeys: Object.keys(fields), done, undo });
  } catch (e) {
    if (isTimeout(e)) {
      toast(t('actions.timeoutRechecked'), 'error');
    } else {
      if (resync) {
        // Not awaited: the lock on the ids must not wait for the re-read; it never rejects.
        rereadIssues(kit, ids, connectionId);
      }
      // 403 on PUT is almost always a missing event:write (the scopes snapshot may be stale, ADR 0006): hint what to grant.
      const forbidden = e?.status === 403 || errCode(e) === 'sentry_forbidden';
      toast(forbidden ? `${errText(e)}. ${scopeHint('event:write')}` : errText(e), 'error');
    }
  } finally {
    for (const id of ids) {
      pendingAct.delete(id);
    }
    mutation.destroy();
  }
}

const ARCHIVE_FOR = [
  [60, 'actions.archiveForHours', 1],
  [1440, 'actions.archiveForHours', 24],
  [10080, 'actions.archiveForDays', 7],
];

/**
 * Named actions (the ORC-7 contract): the only place where the patch for issues.update is built.
 * actionsFor(ctx).<name>(ids, arg, connectionId) — connectionId of the connection the button or menu was drawn on.
 * One set per ctx (WeakMap): list rows and the card take it from their own ctx.
 */
const actionSets = new WeakMap();
export function actionsFor(ctx) {
  if (!actionSets.has(ctx)) {
    actionSets.set(ctx, makeActions(ctx));
  }
  return actionSets.get(ctx);
}

// Undo of Resolve and Archive (the owner's decision, ORC-53): back to unresolved, whatever the status was before.
const UNDO_TO_UNRESOLVED = Object.freeze({ patch: { status: 'unresolved' } });

/**
 * State of the issue in the panel cache right now (the card, else a list row): the source of the "previous values" for Undo.
 * Read before the optimistic edit. undefined — the issue has no copy in the panel.
 */
function priorFields(kit, connectionId, id) {
  const copy = kit.get(keys.issue(connectionId, id)) ?? cachedRows(kit, connectionId, [id])[0];
  return copy && actionFields(copy);
}

/** Inverse of Unresolve: the status it replaced; an archive for a duration is not restorable (the duration is not in the cache). */
function statusUndo(prior) {
  if (prior?.status === 'resolved') {
    return { patch: { status: 'resolved' } };
  }
  const forever = ['archived_until_escalating', 'archived_forever'];
  return prior?.status === 'ignored' && forever.includes(prior.substatus)
    ? { patch: { status: 'ignored', substatus: prior.substatus } }
    : null;
}

/** Inverse of Assign: the previous assignee (or none); unknown without a cached copy. */
function assignUndo(prior) {
  if (!prior) {
    return null;
  }
  const was = prior.assignedTo;
  return was?.type && was.id
    ? { patch: { assignedTo: `${was.type}:${was.id}` }, assignee: was }
    : { patch: { assignedTo: '' }, assignee: null };
}

/** One inverse for all ids: Undo is offered only when it is the same for every one of them (the UI sends one id). */
function commonUndo(ids, of) {
  const list = ids.map(of);
  const first = list[0];
  return first && list.every((u) => u && JSON.stringify(u) === JSON.stringify(first)) ? first : null;
}

/** skips.add / skips.remove for each id; the last response (the full list of skips) goes into the cache the list observes. */
async function skipRequest(ctx, name, ids, connectionId, done, undo) {
  if (!connectionId || currentConn(ctx)?.id !== connectionId) {
    return;
  }
  try {
    let res;
    for (const id of ids) {
      res = await ctx.request(name, { connectionId, id });
    }
    ctx.query.client.setQueryData(keys.skips(connectionId), res);
    toast(done, 'ok', undo ? UNDO_TOAST_MS : undefined, undo);
  } catch (e) {
    toast(errText(e), 'error');
  }
}

/**
 * links.add / links.remove for the focused workspace; the response (all links + current workspace) goes into the cache the
 * list observes. `changed` is the worker's added/removed flag: when nothing changed, the toast says so instead of `done`.
 */
async function linkRequest(ctx, name, input, connectionId, done, noChange) {
  if (!connectionId || currentConn(ctx)?.id !== connectionId) {
    return;
  }
  try {
    const { added, removed, ...data } = await ctx.request(name, { connectionId, ...input });
    ctx.query.client.setQueryData(keys.links(connectionId), data);
    const changed = name === REQ.linksAdd ? added : removed;
    toast(changed === false ? noChange : done, changed === false ? 'warn' : 'ok');
  } catch (e) {
    toast(errText(e), 'error');
  }
}

function makeActions(ctx) {
  const update = (ids, patch, opts) => updateIssues(ctx, ids, patch, opts);
  const priorUndo = (ids, connectionId, inverse) =>
    commonUndo(ids, (id) => inverse(priorFields(ctx.query, connectionId, id)));
  return {
    resolve: (ids, _arg, connectionId) =>
      update(ids, { status: 'resolved' }, { connectionId, done: t('actions.done.resolved'), undo: UNDO_TO_UNRESOLVED }),
    resolveNextRelease: (ids, _arg, connectionId) =>
      update(
        ids,
        { status: 'resolved', statusDetails: { inNextRelease: true } },
        { connectionId, done: t('actions.done.resolvedNextRelease'), undo: UNDO_TO_UNRESOLVED },
      ),
    archiveUntilEscalating: (ids, _arg, connectionId) =>
      update(
        ids,
        { status: 'ignored', substatus: 'archived_until_escalating' },
        { connectionId, done: t('actions.done.archived'), undo: UNDO_TO_UNRESOLVED },
      ),
    archiveForever: async (ids, _arg, connectionId) => {
      const ok = await confirmBox(
        t('actions.archiveForeverTitle'),
        t('actions.archiveForeverText'),
        t('actions.archiveForeverOk'),
        true,
      );
      if (ok) {
        await update(
          ids,
          { status: 'ignored', substatus: 'archived_forever' },
          { connectionId, done: t('actions.done.archived'), undo: UNDO_TO_UNRESOLVED },
        );
      }
    },
    archiveFor: (ids, minutes, connectionId) =>
      update(
        ids,
        { status: 'ignored', statusDetails: { ignoreDuration: minutes } },
        { connectionId, done: t('actions.done.archived'), undo: UNDO_TO_UNRESOLVED },
      ),
    unresolve: (ids, _arg, connectionId) =>
      update(
        ids,
        { status: 'unresolved' },
        { connectionId, done: t('actions.done.unresolved'), undo: priorUndo(ids, connectionId, statusUndo) },
      ),
    // actor: { type: 'user'|'team', id, name } | null — unassign.
    assign: (ids, actor, connectionId) =>
      update(
        ids,
        { assignedTo: actor ? `${actor.type}:${actor.id}` : '' },
        {
          connectionId,
          assignee: actor,
          done: actor ? t('actions.done.assigned', { name: actor.name }) : t('actions.done.unassigned'),
          undo: priorUndo(ids, connectionId, assignUndo),
        },
      ),
    bookmark: (ids, on, connectionId) =>
      update(
        ids,
        { isBookmarked: on },
        {
          connectionId,
          done: on ? t('actions.done.bookmarked') : t('actions.done.unbookmarked'),
          undo: { patch: { isBookmarked: !on } },
        },
      ),
    // Local only (ORC-53): nothing goes to Sentry, so no scopes check and no busy lock; the list hears it via the skips cache.
    skip: (ids, _arg, connectionId) =>
      skipRequest(ctx, REQ.skipsAdd, ids, connectionId, t('actions.done.skipped'), {
        label: t('actions.undo'),
        run: () => skipRequest(ctx, REQ.skipsRemove, ids, connectionId, t('actions.done.unskipped')),
      }),
    unskip: (ids, _arg, connectionId) =>
      skipRequest(ctx, REQ.skipsRemove, ids, connectionId, t('actions.done.unskipped')),
    // Local only (ORC-48): the link to the focused workspace lives in the worker's storage, nothing goes to Sentry.
    link: (ids, shortId, connectionId) =>
      linkRequest(
        ctx,
        REQ.linksAdd,
        { issueId: ids[0], shortId },
        connectionId,
        t('actions.done.linked'),
        t('actions.done.alreadyLinked'),
      ),
    unlink: (ids, _arg, connectionId) =>
      linkRequest(
        ctx,
        REQ.linksRemove,
        { issueId: ids[0] },
        connectionId,
        t('actions.done.unlinked'),
        t('actions.done.nothingToUnlink'),
      ),
    markSeen: (ids, _arg, connectionId) =>
      update(ids, { hasSeen: true }, { connectionId, done: t('actions.done.seen') }),
  };
}

/** Disabled state by scopes (can() from ORC-10): null — not checked, the action is allowed; we still catch the 403. */
const deniedBy = (conn, scope) => (can(conn, scope) === false ? { disabled: true, title: scopeHint(scope) } : {});

function archiveItems(actions, ids, connectionId) {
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

/**
 * Row context menu (right click and "⋯"); the Archive and Assign submenus open in place of the same anchor.
 * opts.skip — add "Skip for 24 h" (list rows only: the card is not a list).
 */
export async function issueMenu(ctx, anchor, it, { skip = false } = {}) {
  const actions = actionsFor(ctx);
  const ids = [it.id];
  const conn = currentConn(ctx);
  const connectionId = conn?.id;
  const run = (name, arg) => () => actions[name](ids, arg, connectionId);
  // While an action is in flight for the issue the items are disabled (no scopes hint: it is not about permissions).
  const w = isBusy(it.id) ? { disabled: true } : deniedBy(conn, 'event:write');
  const open = it.status === 'unresolved';
  const perUser = perUserToken(conn);
  // A skipped row is only visible in the "Show" mode: there the menu offers to bring it back.
  const skipped = skip && splitSkipped([it], ctx.query.get(keys.skips(connectionId))).skipped.length > 0;
  // The focused workspace may have changed since the cache was filled: Link / Unlink is decided on fresh data (a failure keeps the cache).
  if (connectionId) {
    await ctx.query.fetch(keys.links(connectionId), { staleTime: 0 }).catch(() => {});
  }
  const linkedHere = linkSets(ctx.query.get(keys.links(connectionId))).here.includes(it.id);
  menu(anchor, [
    it.status !== 'resolved' && { label: t('actions.resolve'), icon: 'check', ...w, onClick: run('resolve') },
    it.status !== 'resolved' && { label: t('actions.resolveNextRelease'), ...w, onClick: run('resolveNextRelease') },
    open && {
      label: t('actions.archive'),
      icon: 'archive',
      hint: '›',
      ...w,
      onClick: () => menu(anchor, archiveItems(actions, ids, connectionId)),
    },
    !open && { label: t('actions.unresolve'), icon: 'undo', ...w, onClick: run('unresolve') },
    '-',
    { label: t('actions.assign'), icon: 'user', hint: '›', ...w, onClick: () => assignMenu(ctx, anchor, it) },
    perUser && {
      label: it.isBookmarked ? t('actions.unbookmark') : t('actions.bookmark'),
      icon: 'bookmark',
      ...w,
      onClick: run('bookmark', !it.isBookmarked),
    },
    perUser && !it.hasSeen && { label: t('actions.markSeen'), icon: 'eye', ...w, onClick: run('markSeen') },
    skip &&
      (skipped
        ? { label: t('actions.unskip'), icon: 'eye', onClick: run('unskip') }
        : { label: t('actions.skip'), icon: 'close', title: t('actions.skipHint'), onClick: run('skip') }),
    linkedHere
      ? { label: t('links.unlink'), icon: 'link', onClick: run('unlink') }
      : { label: t('links.link'), icon: 'link', title: t('links.linkHint'), onClick: run('link', it.shortId) },
    '-',
    { label: t('common.openInSentry'), icon: 'external', onClick: () => openInSentry(it.permalink) },
  ]);
}

/** Assign: "Me" (if users.me is not null), "Unassign", members with search, teams. The worker caches the directories. */
async function assignMenu(ctx, anchor, it) {
  const actions = actionsFor(ctx);
  const conn = currentConn(ctx);
  const connectionId = conn?.id;
  const loading = menu(anchor, [{ label: t('actions.loading'), disabled: true }]);
  const ask = (name, scope) =>
    can(conn, scope) === false ? Promise.resolve(null) : request(name, { connectionId }, LIST_TIMEOUT_MS);
  // Only a personal token knows users/me (ADR 0006): for an integration/org token we do not ask for "Me" at all.
  const [members, teams, me] = await Promise.allSettled([
    ask(REQ.membersList, 'member:read'),
    ask(REQ.teamsList, 'team:read'),
    perUserToken(conn) ? request(REQ.usersMe, { connectionId }, LIST_TIMEOUT_MS) : Promise.resolve(null),
  ]);
  // The menu was closed while the directories loaded, or the connection changed — do not reopen it.
  if (!loading.isConnected || currentConn(ctx)?.id !== connectionId) {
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
 * Action buttons in the card: Resolve/Unresolve, Archive, Assign, "⋯". props: { issue, connectionId }.
 * "Busy" is an issues.update mutation with meta.ids (kit.mutating): the buttons grey out in place, the card header is not re-rendered.
 */
export class CardActions extends Component {
  render() {
    const it = this.props.issue;
    const { connectionId } = this.props;
    const actions = actionsFor(this.ctx);
    const ids = [it.id];
    const denied = deniedBy(currentConn(this.ctx), 'event:write');
    // locked — the button is unavailable by permissions regardless of "busy".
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
          onClick: (e) => issueMenu(this.ctx, e.currentTarget, it),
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
            btn(t('actions.archive'), 'archive', (el) => menu(el, archiveItems(actions, ids, connectionId)), {
              'aria-haspopup': 'menu',
            }),
          ]
        : btn(t('actions.unresolve'), 'undo', () => actions.unresolve(ids, null, connectionId)),
      btn(t('actions.assign'), 'user', (el) => assignMenu(this.ctx, el, it), { 'aria-haspopup': 'menu' }),
      // Its own component: the button state comes from the permission check (fix.check), not from issue-update busy.
      h('span', { class: 'slot-root fix-slot' }),
      more,
    );
    this.setBusy(isBusy(it.id));
    return root;
  }

  mounted() {
    const id = this.props.issue.id;
    this.child(FixButton, this.props, this.$('.fix-slot'));
    // The "⋯" menu reads the links from the cache (Link / Unlink by state): the card keeps it loaded when opened without the list.
    this.query({ key: keys.links(this.props.connectionId), staleTime: LINKS_STALE_MS, refetchOnFocus: true }, () => {});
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

/**
 * issues.changed { ids, connectionId } from another panel (sidebar ↔ tab) — re-read the affected rows and the card
 * (kit.onEvent, ADR 0014 item 5); ctx — the panel's connection is taken from it (currentConn). The poller's { fresh } event arrives here too: without ids it is not ours.
 */
export async function refreshChanged(payload, ctx) {
  const { connectionId } = payload ?? {};
  if (!Array.isArray(payload?.ids) || !connectionId || currentConn(ctx)?.id !== connectionId) {
    return;
  }
  const kit = ctx.query;
  const now = Date.now();
  const foreign = payload.ids.map(String).filter((id) => {
    const own = ownUpdates.get(id);
    if (own) {
      ownUpdates.delete(id);
    }
    return !(own > now) && !isBusy(id) && hasCopies(kit, id, connectionId);
  });
  // The response lands in the card cache — the card re-renders via its own subscription; list rows — by replacing the action fields.
  const res = await Promise.allSettled(
    foreign.slice(0, MAX_CHANGED_READBACK).map((id) => readIssue(kit, connectionId, id)),
  );
  const fresh = res.flatMap((r) => (r.status === 'fulfilled' && r.value?.id && !isBusy(r.value.id) ? [r.value] : []));
  patchRows(kit, connectionId, freshPatches(fresh));
}
