// Orca передаёт панели `code` ошибки; `status`/`detail` (HTTP-статус и тело ответа Sentry) тоже доходят.
// `code` — host error code Orca (не код Sentry): код Sentry остаётся внутри `detail` объектной формы.
// Стабильный код для перевода (ERROR_CODES) до панели доходит только в `message` как префикс `[code] ` (ADR 0007).
export class SentryError extends Error {
  code = 'action_failed';

  constructor(message, { status, detail, resetAt, errorCode } = {}) {
    super(errorCode ? `[${errorCode}] ${message}` : message);
    this.name = 'SentryError';
    if (errorCode) {
      this.errorCode = errorCode;
    }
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
