import { Component } from '../../kit/panel/component.js';
import { t } from '../i18n.js';
import { currentConn } from '../core/conn.js';
import { append, clear, h, icon } from '../core/dom.js';
import { errText } from '../core/errors.js';
import { keys, timeoutOf } from '../core/queries.js';
import { can, scopeHint } from '../core/scopes.js';
import { REQ } from '../core/transport.js';
import { afterMergeResolve } from './actions.js';

// "Branch merged — resolve the issue?" (ORC-50). The worker only proposes; every write to Sentry starts from the Resolve button here
// and goes through merge.resolve (which re-reads the issue first). The toggle is the per-repository switch of the focused workspace.

const STALE_MS = 15000;
const pairKey = (it) => `${it.issueId}|${it.workspaceId}`;

/**
 * Proposals of the connection + the repository switch. props: { connectionId }. Branch names and short ids reach the page as text
 * nodes only (h()), never as markup.
 */
export class MergeBar extends Component {
  render() {
    return h('div', { class: 'merge-bar' });
  }

  mounted() {
    this.busy = new Set();
    this.toggling = false;
    const { connectionId } = this.props;
    this.pending = this.query({ key: keys.merge(connectionId), staleTime: STALE_MS, refetchOnFocus: true }, () =>
      this.draw(),
    );
    this.switch = this.query({ key: keys.autoclose(), staleTime: STALE_MS, refetchOnFocus: true }, () => this.draw());
    // Asks the worker to look now (on show and on focus): it answers at once and checks in the background, the result arrives as
    // merge.changed. A failure is not shown: the regular timer keeps checking.
    this.query({ key: keys.mergeCheck(), staleTime: STALE_MS, refetchOnFocus: true }, () => {});
    this.draw();
  }

  draw() {
    if (this.destroyed) {
      return;
    }
    const items = this.pending.result.data?.items ?? [];
    const sw = this.switch.result.data;
    const denied = can(currentConn(this.ctx), 'event:write') === false;
    append(clear(this.root), [
      items.map((it) => this.banner(it, denied)),
      sw?.available === true && this.toggleRow(sw),
    ]);
  }

  banner(it, denied) {
    const busy = this.busy.has(pairKey(it));
    return h(
      'div',
      {
        class: 'merge-banner',
        title: t(it.kind === 'tree' ? 'merge.bannerHintTree' : 'merge.bannerHint', {
          target: it.target,
          commit: it.commit,
        }),
      },
      icon('branch', 13),
      h('span', { class: 'grow merge-text' }, t('merge.banner', { branch: it.branch, issue: it.shortId })),
      h(
        'button',
        {
          class: 'btn sm primary',
          type: 'button',
          disabled: busy || denied,
          title: denied ? scopeHint('event:write') : null,
          onClick: () => this.resolve(it),
        },
        t(busy ? 'merge.resolving' : 'merge.resolve'),
      ),
      h(
        'button',
        {
          class: 'icon-btn',
          type: 'button',
          disabled: busy,
          title: t('merge.dismissHint'),
          'aria-label': t('merge.dismiss'),
          onClick: () => this.dismiss(it),
        },
        icon('close', 12),
      ),
    );
  }

  toggleRow(sw) {
    return h(
      'label',
      { class: 'merge-toggle', title: t('merge.toggleHint', { repo: sw.repo }) },
      h('input', {
        type: 'checkbox',
        checked: sw.enabled === true,
        disabled: this.toggling,
        onChange: (e) => this.setEnabled(e.target.checked === true),
      }),
      h('span', { class: 'ellipsis' }, t('merge.toggle')),
    );
  }

  async setEnabled(enabled) {
    if (this.toggling) {
      return;
    }
    this.toggling = true;
    try {
      this.ctx.query.client.setQueryData(keys.autoclose(), await this.ctx.request(REQ.autocloseSet, { enabled }));
      // Turning it on starts a check in the worker; turning it off hides open proposals.
      this.ctx.query.invalidate(keys.merge(this.props.connectionId));
    } catch (e) {
      this.ctx.overlays.toast(t('merge.toggleFailed', { error: errText(e) }), 'error');
    } finally {
      this.toggling = false;
      this.draw();
    }
  }

  async dismiss(it) {
    const { connectionId } = this.props;
    const key = pairKey(it);
    if (this.busy.has(key)) {
      return;
    }
    this.busy.add(key);
    this.draw();
    try {
      this.ctx.query.client.setQueryData(
        keys.merge(connectionId),
        await this.ctx.request(REQ.mergeDismiss, { connectionId, issueId: it.issueId, workspaceId: it.workspaceId }),
      );
    } catch (e) {
      this.ctx.overlays.toast(t('merge.dismissFailed', { error: errText(e) }), 'error');
      this.ctx.query.invalidate(keys.merge(connectionId));
    } finally {
      this.busy.delete(key);
      this.draw();
    }
  }

  /** The click: the worker re-reads the issue, resolves it (in the next release when the project has one), comments, and we offer Undo. */
  async resolve(it) {
    const { connectionId } = this.props;
    const key = pairKey(it);
    const ctx = this.ctx;
    if (this.busy.has(key) || currentConn(ctx)?.id !== connectionId) {
      return;
    }
    this.busy.add(key);
    this.draw();
    try {
      const out = await ctx.request(
        REQ.mergeResolve,
        { connectionId, issueId: it.issueId, workspaceId: it.workspaceId },
        timeoutOf(REQ.mergeResolve),
      );
      if (out?.outcome === 'resolved') {
        afterMergeResolve(ctx, {
          issue: out.issue,
          connectionId,
          done: t(out.commented === false ? 'merge.doneNoComment' : 'merge.done', { issue: it.shortId }),
        });
      } else {
        ctx.overlays.toast(t('merge.notUnresolved', { issue: it.shortId }), 'warn');
        ctx.query.invalidate(keys.issue(connectionId, it.issueId));
      }
    } catch (e) {
      ctx.overlays.toast(t('merge.failed', { issue: it.shortId, error: errText(e) }), 'error');
    } finally {
      this.busy.delete(key);
      ctx.query.invalidate(keys.merge(connectionId));
      this.draw();
    }
  }
}
