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
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** The one error shape every endpoint returns. */
export interface ErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}
