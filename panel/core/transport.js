import { t } from '../i18n.js';
import { $, h, icon } from './dom.js';

// Подставляется tools/build.mjs из worker/protocol.mjs — не редактировать руками.
export const REQ = /*@protocol*/ {}; /*@end*/

export const hasOrca = typeof window !== 'undefined' && typeof window.orca !== 'undefined';

// Открыто полноэкранным табом (custom editor), а не панелью сайдбара; ветвления — с табом (ORC-6).
const _IN_TAB = hasOrca && !!window.orca.document;

export async function request(name, input, timeoutMs = 30000) {
  if (!hasOrca) {
    throw new Error(t('app.openInOrca'));
  }
  input = JSON.parse(JSON.stringify(input ?? {})); // Orca отклоняет undefined во входе как invalid input
  const send = async (name, input) => {
    if (window.orca.plugin?.request) {
      return await window.orca.plugin.request(name, input, { timeoutMs });
    }
    const r = await window.orca.host.call('plugin.request', { name, input, timeoutMs });
    return r.output;
  };
  try {
    const out = await send(name, input);
    // Ответ больше лимита Orca (1 MiB) приходит частями — дочитать и склеить.
    if (!out || typeof out !== 'object' || !out.__parts) {
      return out;
    }
    const { id, count } = out.__parts;
    let text = out.part;
    for (let index = 1; index < count; index++) {
      text += (await send(REQ.answerPart, { id, index })).part;
    }
    return JSON.parse(text);
  } catch (e) {
    if (/changed or is no longer approved/i.test(e?.message || '')) {
      pluginUpdated();
    }
    throw e;
  }
}

/** Плагин обновлён (или ждёт повторного одобрения): эта страница — старая, предложить перезагрузку. */
let updateShown = false;

function pluginUpdated() {
  if (updateShown) {
    return;
  }
  updateShown = true;
  $('#banner').append(
    h(
      'div',
      { class: 'update-bar' },
      icon('refresh', 13),
      h('span', { class: 'grow' }, t('update.message')),
      h('button', { class: 'btn sm primary', onClick: () => location.reload() }, t('common.reload')),
    ),
  );
}
