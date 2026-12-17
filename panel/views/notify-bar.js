import { t, fmtRelative } from '../i18n.js';
import { $, append, clear, h, icon } from '../core/dom.js';
import { toast } from '../core/overlays.js';
import { notif } from '../core/state.js';
import { REQ, request } from '../core/transport.js';
import { errText } from '../core/errors.js';
import { refreshAll } from './issues.js';

const CHECK_TIMEOUT_MS = 40000;

function fillNotifyBar(bar) {
  // append() из h(), не bar.append: нативный append печатает `false` текстом.
  append(bar, [
    h(
      'button',
      { class: 'btn sm', disabled: notif.checking, onClick: checkNow },
      icon('bell', 13),
      t(notif.checking ? 'notify.checking' : 'notify.checkNow'),
    ),
    notif.unseen > 0 &&
      h(
        'button',
        { class: 'badge new', title: t('notify.newIssuesHint'), onClick: () => refreshAll() },
        t('notify.newIssues', { count: notif.unseen }),
      ),
    h(
      'span',
      { class: 'grow ellipsis notify-time' },
      notif.checkedAt ? t('notify.checkedAt', { time: fmtRelative(notif.checkedAt) }) : '',
    ),
  ]);
  return bar;
}

export const notifyBar = () => fillNotifyBar(h('div', { class: 'notify-bar', id: 'notify-bar' }));

export function renderNotifyBar() {
  const bar = $('#notify-bar');
  if (bar) {
    fillNotifyBar(clear(bar));
  }
}

async function checkNow() {
  if (notif.checking) {
    return;
  }
  notif.checking = true;
  renderNotifyBar();
  try {
    const r = await request(REQ.notifyCheck, {}, CHECK_TIMEOUT_MS);
    notif.checkedAt = r?.checkedAt || notif.checkedAt;
    toast(r?.fresh ? t('notify.checkDone', { count: r.fresh }) : t('notify.checkNone'));
  } catch (e) {
    toast(t('notify.checkFailed', { error: errText(e) }), 'error');
  } finally {
    notif.checking = false;
    renderNotifyBar();
  }
}
