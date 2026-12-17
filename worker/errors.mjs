// Orca передаёт панели `code` ошибки; `status`/`detail` (HTTP-статус и тело ответа Sentry) тоже доходят.
// `code` — host error code Orca (не код Sentry): код Sentry остаётся внутри `detail` объектной формы.
export class SentryError extends Error {
  code = 'action_failed';

  constructor(message, { status, detail, resetAt } = {}) {
    super(message);
    this.name = 'SentryError';
    if (status !== undefined) {
      this.status = status;
    }
    if (detail !== undefined) {
      this.detail = detail;
    }
    if (resetAt !== undefined) {
      this.resetAt = resetAt;
    }
  }
}
