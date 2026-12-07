/**
 * An expected, client-facing error. Anything that is NOT an AppError is treated
 * as a bug: logged with its stack and returned as a generic 500, so internal
 * details never leak to clients.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /**
     * A temporary condition (e.g. lock contention): the same request may
     * succeed if retried. Such errors are never stored as the final answer
     * for an idempotency key.
     */
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'AppError';
  }

  toBody(requestId?: string): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details === undefined ? {} : { details: this.details }),
        ...(requestId === undefined ? {} : { requestId }),
      },
    };
  }
}

/** The one error shape every endpoint returns. */
export interface ErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}
