/** Postgres error codes we react to (https://www.postgresql.org/docs/current/errcodes-appendix.html). */
export const PG = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  LOCK_NOT_AVAILABLE: '55P03', // lock_timeout expired
  DEADLOCK_DETECTED: '40P01',
  QUERY_CANCELED: '57014', // statement_timeout expired
} as const;

interface PgError {
  code: string;
  constraint?: string;
}

export function isPgError(err: unknown, code?: string): err is PgError {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof err.code === 'string' &&
    (code === undefined || err.code === code)
  );
}

/** True if `err` is a unique violation of the named constraint or index. */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  return isPgError(err, PG.UNIQUE_VIOLATION) && err.constraint === constraint;
}
