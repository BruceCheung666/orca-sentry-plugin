import { t } from '../i18n.js';
import { Component } from '../../kit/panel/component.js';
import { h, icon } from '../core/dom.js';
import { pickConn, pinTo, settleConn } from '../core/conn.js';
import { confirmBox, dialog, menu } from '../core/overlays.js';
import { CONNECTIONS_OPTS, keys } from '../core/queries.js';
import { scopeBadge, scopeHelp, warningLines, warningText } from '../core/scopes.js';
import { REQ } from '../core/transport.js';
import { errText } from '../core/errors.js';
import { Notice, issuesMessage } from './notice.js';

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

// Имена из REQ ищутся в момент вызова: модуль не зависит от порядка загрузки (REQ подставляет build).
// secret: true — токен во входе save/test: kit выбрасывает запись из MutationCache на success/error (guardrail 2).
// Список после save/delete/setActive перечитывается в любом исходе (при ошибке мог измениться частично). Без await:
// query-core ждёт onSettled до success/error, и запись с токеном дожила бы в MutationCache до конца перечитывания.
const refreshList = (_data, _error, _vars, _rollback, kit) => {
  void kit.invalidate(keys.connections());
};
const SAVE = () => ({ name: REQ.connectionsSave, secret: true, onSettled: refreshList });
const DELETE = () => ({ name: REQ.connectionsDelete, onSettled: refreshList });
const SET_ACTIVE = () => ({ name: REQ.connectionsSetActive, onSettled: refreshList });
const TEST = () => ({ name: REQ.connectionsTest, secret: true });

/** Один вызов — одна мутация: токен остаётся в наблюдателе только на время вызова (reset), а не до конца жизни экрана. */
async function send(kit, opts, vars) {
  const mutation = kit.mutation(opts);
  try {
    return await mutation.mutate(vars);
  } finally {
    mutation.reset();
  }
}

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

/** Не удалось прочитать список подключений: заголовок, текст ошибки и «Повторить». */
function failedView(e, retry) {
  return h(
    'div',
    { class: 'view' },
    issuesMessage(
      'alert',
      t('connections.loadFailed'),
      errText(e),
      h('button', { class: 'btn', onClick: retry }, icon('refresh'), t('common.retry')),
    ),
  );
}

// Перерисовка нужна, только когда изменилось то, что видно: query-core уведомляет и о смене служебных полей.
const connsChanged = (a, b) => !a || ['data', 'status', 'error'].some((f) => a[f] !== b[f]);

/**
 * Экран подключений (ADR 0014 п. 13.4): список из запроса keys.connections() (общий на страницу), мутации save / delete /
 * setActive / test. Активное подключение — pickConn над запросом и store `conn`. Токен живёт только в поле формы
 * диалога: во входе мутации (secret) он уходит прямо в request, в store, кеш и логи не попадает.
 */
export class ConnectionsScreen extends Component {
  render() {
    return h('div', { class: 'view' });
  }

  mounted() {
    this.shown = null;
    this.toasted = null;
    this.conns = this.query({ key: keys.connections(), ...CONNECTIONS_OPTS }, () => this.onConns());
    // Подсветка активной строки — только по данным списка и перемонтированию экрана (router.render после ответа), не по
    // store conn: закрепление ставится до ответа setActive, а подсветка при этом меняться не должна.
    this.draw();
  }

  onConns() {
    if (connsChanged(this.shown, this.conns.result)) {
      this.draw();
    }
  }

  draw() {
    const r = this.conns.result;
    this.shown = r;
    const data = r.data;
    if (data === undefined) {
      this.root.replaceChildren(...(r.error ? [failedView(r.error, () => this.conns.refetch())] : []));
      return;
    }
    if (r.error && r.error !== this.toasted) {
      // Ошибка перечитывания при данных: список остаётся, сверху тост (один на ошибку).
      this.toasted = r.error;
      this.ctx.overlays.toast(errText(r.error), 'error');
    }
    if (data.connections.length === 0) {
      this.root.replaceChildren(
        h(
          'div',
          { class: 'empty' },
          icon('bug', 28),
          h('div', { class: 'empty-title' }, t('connections.empty')),
          h('p', null, t('connections.emptyText')),
          h('button', { class: 'btn primary', onClick: () => this.edit() }, icon('plus'), t('common.add')),
        ),
      );
      return;
    }
    const activeId = pickConn(data, this.ctx.stores.conn.get())?.id;
    this.root.replaceChildren(
      h(
        'div',
        { class: 'section-head' },
        h('span', { class: 'grow' }, t('connections.title')),
        h('button', { class: 'btn sm', onClick: () => this.edit() }, icon('plus'), t('common.add')),
      ),
      h(
        'div',
        { class: 'conn-list' },
        data.connections.map((c) => this.row(c, c.id === activeId)),
      ),
    );
  }

  row(conn, active) {
    const more = h(
      'button',
      {
        class: 'icon-btn',
        title: t('common.actions'),
        'aria-label': t('common.actions'),
        onClick: (e) => {
          e.stopPropagation();
          menu(more, [
            !active && { label: t('connections.makeActive'), icon: 'check', onClick: () => this.activate(conn) },
            { label: t('common.check'), icon: 'plug', onClick: () => this.check(conn) },
            { label: t('common.edit'), icon: 'edit', onClick: () => this.edit(conn) },
            '-',
            { label: t('common.delete'), icon: 'trash', danger: true, onClick: () => this.confirmDelete(conn) },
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
        onClick: () => !active && this.activate(conn),
        onKeydown: (e) => {
          if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && !active) {
            e.preventDefault();
            this.activate(conn);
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
      !conn.hasToken &&
        h('span', { class: 'badge warn', title: t('connections.noTokenHint') }, t('connections.noToken')),
      conn.hasToken && scopeBadge(conn),
      more,
    );
  }

  /** Форма «добавить / изменить»: «Проверить» и «Сохранить» — мутации test и save; ошибка остаётся в статусе диалога. */
  async edit(conn) {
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
            showTestResult(status, await this.test(input(v)));
          },
        },
      ],
      submit: (v) => this.save(input(v)),
    });
    if (saved) {
      this.ctx.overlays.toast(isNew ? t('toast.connectionAdded') : t('toast.connectionSaved'));
      if (isNew && saved.connections.length === 1) {
        this.ctx.router.replace('issues');
      }
      this.ctx.router.render();
    }
  }

  /** connections.save: input { id?, name, url, org, token? } — токен здесь только на время вызова (secret-мутация). */
  save(input) {
    return send(this.ctx.query, SAVE(), input);
  }

  /** connections.test: по полям формы (с токеном) или по { id } (токен берёт воркер из keyring). */
  test(input) {
    return send(this.ctx.query, TEST(), input);
  }

  /** «Проверить» из меню строки. */
  async check(conn) {
    const { toast } = this.ctx.overlays;
    try {
      const res = await this.test({ id: conn.id });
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

  async confirmDelete(conn) {
    const ok = await confirmBox(
      t('connections.deleteTitle'),
      t('connections.deleteMessage', { name: conn.name }),
      t('common.delete'),
      true,
    );
    if (ok) {
      await this.remove(conn);
    }
  }

  async remove(conn) {
    try {
      await send(this.ctx.query, DELETE(), { id: conn.id });
      this.ctx.overlays.toast(t('toast.connectionDeleted'));
    } catch (e) {
      this.ctx.overlays.toast(errText(e), 'error');
    }
    this.ctx.router.render();
  }

  async activate(conn) {
    // Выбор пользователя: таб закрепляет это подключение (в сайдбаре pinnedId не читается).
    pinTo(this.ctx, conn.id);
    try {
      await send(this.ctx.query, SET_ACTIVE(), { id: conn.id });
    } catch (e) {
      this.ctx.overlays.toast(errText(e), 'error');
    }
    this.ctx.router.render();
  }
}

/**
 * Экран маршрута connections (SCREENS.connections): читает список подключений (один запрос на страницу) и отдаёт описание
 * экрана { Cls, props } — монтирует его раскладка в main (shell.js showMain). data — connections.list, если раскладка его
 * уже читала. Ошибка чтения — описание Notice с «Повторить»: прежний экран слота остаётся, пока идёт ответ.
 */
export async function viewConnections(ctx, data) {
  try {
    data ??= await ctx.query.fetch(keys.connections(), CONNECTIONS_OPTS);
    settleConn(ctx, data);
  } catch (e) {
    return {
      Cls: Notice,
      props: { title: t('connections.loadFailed'), text: errText(e), retry: () => ctx.router.render() },
    };
  }
  return { Cls: ConnectionsScreen, props: {} };
}
