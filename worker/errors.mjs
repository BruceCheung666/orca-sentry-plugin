// Orca передаёт панели `code` ошибки; `status`/`detail` (HTTP-статус и тело ответа Sentry) тоже доходят.
export class SentryError extends Error {
  code = 'action_failed';

  constructor(message, { status, detail } = {}) {
    super(message);
    this.name = 'SentryError';
    if (status !== undefined) {
      this.status = status;
    }
    if (detail !== undefined) {
      this.detail = detail;
    }
  }
}
