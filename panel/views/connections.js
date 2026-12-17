import { t } from '../i18n.js';
import { h, icon } from '../core/dom.js';
import { confirmBox, dialog, menu, toast } from '../core/overlays.js';
import { scopeBadge, scopeHelp, warningLines, warningText } from '../core/scopes.js';
import { pickConn, state } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { errText } from '../core/errors.js';
import { router } from '../core/router.js';

const TEST_TIMEOUT_MS = 40000; // два запроса к Sentry по 15 с

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function showTestResult(status, res) {
  const lines = [
    res.org && t('connections.testOrg', { name: res.org.name, slug: res.org.slug }),
    res.user ? t('connections.testUser', { name: res.user.name || res.user.id }) : t('connections.testNoUser'),
    res.scopes.length > 0 && t('connections.testScopes', { list: res.scopes.join(', ') }),
  ].filter(Boolean);
  if (res.warnings.length > 0) {
    status.show('warn', res.ok ? t('connections.testWarn') : t('connections.testBad'), [
      ...warningLines(res.warnings),
      ...lines,
    ]);
  } else {
    status.show('ok', t('connections.testOk'), lines);
  }
}

async function editConnection(conn) {
  const isNew = !conn;
  const input = (v) => ({ id: conn?.id, name: v.name, url: v.url, org: v.org, token: v.token.trim() || undefined });
  const saved = await dialog({
    title: isNew ? t('connections.newTitle') : t('connections.editTitle'),
    ok: t('common.save'),
    fields: [
      { key: 'name', label: t('connections.fieldName'), value: conn?.name, placeholder: 'Prod' },
      {
        key: 'url',
        label: t('connections.fieldUrl'),
        value: conn?.url ?? 'https://sentry.io',
        placeholder: 'https://sentry.example.com',
        hint: t('connections.urlHint'),
      },
      { key: 'org', label: t('connections.fieldOrg'), value: conn?.org, placeholder: 'my-org' },
      {
        key: 'token',
        label: isNew ? t('connections.fieldToken') : t('connections.fieldTokenNew'),
        type: 'password',
        placeholder: isNew ? 'sntryu_…' : t('connections.tokenKeep'),
        hint: [t('connections.tokenHint'), scopeHelp()],
        onInput: (v, status) => {
          if (v.trim().startsWith('sntrys_')) {
            status.show('warn', warningText('organization token has only org:ci scope'));
          } else {
            status.hide();
          }
        },
      },
    ],
    actions: [
      {
        label: t('common.check'),
        run: async (v, status) => {
          status.show('busy', t('connections.testing'));
          showTestResult(status, await request(REQ.connectionsTest, input(v), TEST_TIMEOUT_MS));
        },
      },
    ],
    submit: (v) => request(REQ.connectionsSave, input(v)),
  });
  if (saved) {
    toast(isNew ? t('toast.connectionAdded') : t('toast.connectionSaved'));
    if (isNew && saved.connections.length === 1) {
      router.replace('issues');
    }
    router.render();
  }
}

async function testConnection(conn) {
  try {
    const res = await request(REQ.connectionsTest, { id: conn.id }, TEST_TIMEOUT_MS);
    if (res.warnings.length > 0) {
      toast(`${conn.name}: ${warningLines(res.warnings).join('. ')}`, 'warn', 9000);
    } else if (res.org) {
      toast(t('connections.workingOrg', { name: conn.name, org: res.org.name }));
    } else {
      toast(t('connections.working', { name: conn.name }));
    }
  } catch (e) {
    toast(`${conn.name}: ${errText(e)}`, 'error');
  }
}

async function deleteConnection(conn) {
  if (
    !(await confirmBox(
      t('connections.deleteTitle'),
      t('connections.deleteMessage', { name: conn.name }),
      t('common.delete'),
      true,
    ))
  ) {
    return;
  }
  try {
    await request(REQ.connectionsDelete, { id: conn.id });
    toast(t('toast.connectionDeleted'));
  } catch (e) {
    toast(errText(e), 'error');
  }
  router.render();
}

async function setActiveConnection(conn) {
  // Выбор пользователя: таб закрепляет это подключение (в сайдбаре pinnedId не читается).
  state.pinnedId = conn.id;
  try {
    await request(REQ.connectionsSetActive, { id: conn.id });
  } catch (e) {
    toast(errText(e), 'error');
  }
  router.render();
}

function connectionRow(conn, active) {
  const more = h(
    'button',
    {
      class: 'icon-btn',
      title: t('common.actions'),
      'aria-label': t('common.actions'),
      onClick: (e) => {
        e.stopPropagation();
        menu(more, [
          !active && { label: t('connections.makeActive'), icon: 'check', onClick: () => setActiveConnection(conn) },
          { label: t('common.check'), icon: 'plug', onClick: () => testConnection(conn) },
          { label: t('common.edit'), icon: 'edit', onClick: () => editConnection(conn) },
          '-',
          { label: t('common.delete'), icon: 'trash', danger: true, onClick: () => deleteConnection(conn) },
        ]);
      },
    },
    icon('more'),
  );
  return h(
    'div',
    {
      class: `conn${active ? ' active' : ''}`,
      role: 'button',
      tabindex: '0',
      title: active ? t('connections.activeTitle') : t('connections.makeActive'),
      onClick: () => !active && setActiveConnection(conn),
      onKeydown: (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && !active) {
          e.preventDefault();
          setActiveConnection(conn);
        }
      },
    },
    h('span', { class: 'conn-dot', 'aria-hidden': 'true' }),
    h(
      'div',
      { class: 'grow' },
      h('div', { class: 'conn-name ellipsis' }, conn.name),
      h('div', { class: 'conn-sub dim ellipsis' }, `${conn.org} · ${hostOf(conn.url)}`),
    ),
    !conn.hasToken && h('span', { class: 'badge warn', title: t('connections.noTokenHint') }, t('connections.noToken')),
    conn.hasToken && scopeBadge(conn),
    more,
  );
}

export async function viewConnections(prefetched) {
  let data = prefetched;
  try {
    data ??= await request(REQ.connectionsList);
    state.conn = pickConn(data);
  } catch (e) {
    return h(
      'div',
      { class: 'view' },
      h(
        'div',
        { class: 'empty' },
        icon('alert', 28),
        h('div', { class: 'empty-title' }, t('connections.loadFailed')),
        h('p', null, errText(e)),
        h('button', { class: 'btn', onClick: () => router.render() }, icon('refresh'), t('common.retry')),
      ),
    );
  }
  if (data.connections.length === 0) {
    return h(
      'div',
      { class: 'view' },
      h(
        'div',
        { class: 'empty' },
        icon('bug', 28),
        h('div', { class: 'empty-title' }, t('connections.empty')),
        h('p', null, t('connections.emptyText')),
        h('button', { class: 'btn primary', onClick: () => editConnection() }, icon('plus'), t('common.add')),
      ),
    );
  }
  return h(
    'div',
    { class: 'view' },
    h(
      'div',
      { class: 'section-head' },
      h('span', { class: 'grow' }, t('connections.title')),
      h('button', { class: 'btn sm', onClick: () => editConnection() }, icon('plus'), t('common.add')),
    ),
    h(
      'div',
      { class: 'conn-list' },
      data.connections.map((c) => connectionRow(c, c.id === state.conn?.id)),
    ),
  );
}
