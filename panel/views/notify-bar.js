import { Component } from '../../kit/panel/component.js';
import { t, fmtRelative } from '../i18n.js';
import { append, clear, h, icon } from '../core/dom.js';
import { keys } from '../core/queries.js';
import { REQ } from '../core/transport.js';
import { errText } from '../core/errors.js';

/** Событие поллера issues.changed { fresh, checkedAt } (ORC-8) → store `notify`. Список и кеш запросов оно не трогает. */
export function applyPoll(store, payload) {
  const fresh = Number(payload?.fresh) || 0;
  const checkedAt = Number(payload?.checkedAt) || 0;
  store.set((s) => ({ unseen: s.unseen + fresh, checkedAt: checkedAt || s.checkedAt }), 'notify/poll');
}

/**
 * Полоса уведомлений над списком (ADR 0014 п. 13.4): «Check now», счётчик «N new» и время проверки — из store `notify`;
 * идущая проверка — мутация notify.check (кнопка гаснет по kit.mutating, поэтому не залипает после ошибки и таймаута).
 * props: { connectionId } — «N new» перезапрашивает списки этого подключения.
 */
export class NotifyBar extends Component {
  render() {
    return h('div', { class: 'notify-bar' });
  }

  mounted() {
    this.checking = false;
    this.run = this.mutation({
      name: REQ.notifyCheck,
      // Колбэки мутации переживают уход с экрана: проверка дошла — время и тост не теряются.
      onSuccess: (r) => {
        if (r?.checkedAt) {
          this.ctx.stores.notify.set({ checkedAt: r.checkedAt }, 'notify/check');
        }
        this.ctx.overlays.toast(r?.fresh ? t('notify.checkDone', { count: r.fresh }) : t('notify.checkNone'));
      },
      onError: (e) => this.ctx.overlays.toast(t('notify.checkFailed', { error: errText(e) }), 'error'),
    });
    this.watch(
      this.ctx.stores.notify,
      (s) => s,
      () => this.draw(),
    );
    this.track(
      this.ctx.query.mutating({ name: REQ.notifyCheck }, (n) => {
        this.checking = n > 0;
        this.draw();
      }),
    );
    this.draw();
  }

  draw() {
    if (this.destroyed) {
      return;
    }
    const { unseen, checkedAt } = this.ctx.stores.notify.get();
    // append() из h(), не root.append: нативный append печатает `false` текстом.
    append(clear(this.root), [
      h(
        'button',
        { class: 'btn sm', disabled: this.checking, onClick: () => this.check() },
        icon('bell', 13),
        t(this.checking ? 'notify.checking' : 'notify.checkNow'),
      ),
      unseen > 0 &&
        h(
          'button',
          {
            class: 'badge new',
            title: t('notify.newIssuesHint'),
            onClick: () => this.ctx.query.invalidate(keys.issuesOf(this.props.connectionId)),
          },
          t('notify.newIssues', { count: unseen }),
        ),
      h(
        'span',
        { class: 'grow ellipsis notify-time' },
        checkedAt ? t('notify.checkedAt', { time: fmtRelative(checkedAt) }) : '',
      ),
    ]);
  }

  async check() {
    if (this.checking || this.run.result.status === 'pending') {
      return;
    }
    // Ошибку и тост показывает onError мутации — здесь её только гасим.
    await this.run.mutate({}).catch(() => {});
  }
}
