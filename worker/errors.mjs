// Orca passes the error `code` to the panel; `status`/`detail` (HTTP status and Sentry response body) get through too.
// `code` is an Orca host error code (not a Sentry code): the Sentry code stays inside the object-form `detail`.
// The stable translation code (ERROR_CODES) reaches the panel only in `message` as a `[code] ` prefix (ADR 0007).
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
