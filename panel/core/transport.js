import { t } from '../i18n.js';
import { $, h, icon } from './dom.js';

// Substituted by tools/build.mjs from worker/protocol.mjs: do not edit by hand.
export const REQ = /*@protocol*/ {}; /*@end*/

export const hasOrca = typeof window !== 'undefined' && typeof window.orca !== 'undefined';

export async function request(name, input, timeoutMs = 30000) {
  if (!hasOrca) {
    throw new Error(t('app.openInOrca'));
  }
  input = JSON.parse(JSON.stringify(input ?? {})); // Orca rejects undefined in the input as invalid input
  const send = async (name, input) => {
    if (window.orca.plugin?.request) {
      return await window.orca.plugin.request(name, input, { timeoutMs });
    }
    const r = await window.orca.host.call('plugin.request', { name, input, timeoutMs });
    return r.output;
  };
  try {
    const out = await send(name, input);
    // A response over the Orca limit (1 MiB) arrives in chunks: read the rest and join them.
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

/** The plugin was updated (or awaits re-approval): this page is stale, offer a reload. */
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
