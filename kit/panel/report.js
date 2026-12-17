// Сбой в слушателе/обработчике не должен рвать цепочку уведомлений (query-core, store.set), но и не должен пропасть:
// в логгер (если есть и включён) и наружу отдельным вызовом — reportError браузера, в Node — отложенный throw.

/** @param {{ debug: Function } | undefined} log  @param {string} what где случилось  @param {unknown} error */
export function report(log, what, error) {
  try {
    log?.debug(what, error);
  } catch {
    // Логгер — не повод терять исходную ошибку.
  }
  if (typeof globalThis.reportError === 'function') {
    globalThis.reportError(error);
  } else {
    setTimeout(() => {
      throw error;
    });
  }
}
