import { Component } from '../../kit/panel/component.js';
import { t, fmtRelative } from '../i18n.js';
import { append, clear, h, icon } from '../core/dom.js';
import { keys } from '../core/queries.js';
import { REQ } from '../core/transport.js';
import { errText } from '../core/errors.js';

/** The poller event issues.changed { fresh, checkedAt } (ORC-8) → the `notify` store. It does not touch the list or the query cache. */
export function applyPoll(store, payload) {
  const fresh = Number(payload?.fresh) || 0;
  const checkedAt = Number(payload?.checkedAt) || 0;
  store.set((s) => ({ unseen: s.unseen + fresh, checkedAt: checkedAt || s.checkedAt }), 'notify/poll');
}

/**
 * Notification bar above the list (ADR 0014 item 13.4): "Check now", the "N new" counter and the check time — from the `notify` store;
 * a check in progress is the notify.check mutation (the button greys out via kit.mutating, so it does not stick after an error or timeout).
 * props: { connectionId } — "N new" refetches the lists of this connection.
 */
export class NotifyBar extends Component {
  render() {
    return h('div', { class: 'notify-bar' });
  }

  mounted() {
    this.checking = false;
    this.run = this.mutation({
      name: REQ.notifyCheck,
      // Mutation callbacks outlive leaving the screen: once the check completes, the time and toast are not lost.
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
    // append() from h(), not root.append: the native append prints `false` as text.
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
    // The mutation's onError shows the error and toast — here we only swallow it.
    await this.run.mutate({}).catch(() => {});
  }
}
