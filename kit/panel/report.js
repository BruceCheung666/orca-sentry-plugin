// A failure in a listener/handler must not break the notification chain (query-core, store.set), but must not vanish:
// it goes to the logger (if present and enabled) and outward via a separate call — the browser's reportError, in Node a deferred throw.

/** @param {{ debug: Function } | undefined} log  @param {string} what where it happened @param {unknown} error */
export function report(log, what, error) {
  try {
    log?.debug(what, error);
  } catch {
    // A logger failure is no reason to lose the original error.
  }
  if (typeof globalThis.reportError === 'function') {
    globalThis.reportError(error);
  } else {
    setTimeout(() => {
      throw error;
    });
  }
}
