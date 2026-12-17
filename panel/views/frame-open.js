import { t } from '../i18n.js';
import { h } from '../core/dom.js';
import { errText } from '../core/errors.js';
import { REQ } from '../core/transport.js';

// Воркер ищет файл stat'ами и ждёт CLI Orca (до 15 с) — запас сверху.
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
 * Имя файла кадра: с путём — кнопка «открыть в редакторе» (клик не сворачивает кадр), без пути — текст.
 * env: { ctx, connectionId } — подключение карточки, запрос и тост берутся из ctx.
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
