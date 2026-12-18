import { t } from '../i18n.js';
import { h } from '../core/dom.js';
import { errText } from '../core/errors.js';
import { REQ } from '../core/transport.js';

// The worker looks for the file with stat calls and waits for the Orca CLI (up to 15 s) — with a margin on top.
const FRAME_OPEN_TIMEOUT_MS = 20000;

const frameHasPath = (f) => Boolean(f.absPath || f.filename);

async function openFrameInEditor({ ctx, connectionId }, f, btn) {
  const toast = ctx.overlays.toast;
  btn.disabled = true;
  try {
    const r = await ctx.request(
      REQ.frameOpen,
      {
        connectionId,
        filename: f.filename,
        absPath: f.absPath,
        module: f.module,
        lineNo: f.lineNo,
        colNo: f.colNo,
      },
      FRAME_OPEN_TIMEOUT_MS,
    );
    if (!r?.opened) {
      toast(t(r?.reason === 'no_workspace' ? 'frame.noWorkspace' : 'frame.notFound'), 'error');
    }
  } catch (e) {
    toast(errText(e), 'error');
  } finally {
    btn.disabled = false;
  }
}

/**
 * Frame file name: with a path — an "open in editor" button (a click does not collapse the frame), without a path — text.
 * env: { ctx, connectionId } — the card's connection; the request and toast come from ctx.
 */
export function frameFile(env, f, file) {
  if (!frameHasPath(f)) {
    return h('span', { class: 'frame-file ellipsis' }, file);
  }
  return h(
    'button',
    {
      type: 'button',
      class: 'frame-file frame-open ellipsis',
      title: t('frame.open', { path: f.absPath || file }),
      onClick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        openFrameInEditor(env, f, e.currentTarget);
      },
    },
    file,
  );
}
