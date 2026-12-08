import pino from 'pino';
import type { Config } from '../config/env';

export type Logger = pino.Logger;

/** Structured JSON logs: easy to search and to ship to a log system later. */
export function createLogger(config: Pick<Config, 'LOG_LEVEL' | 'NODE_ENV'>): Logger {
  return pino({
    level: config.LOG_LEVEL,
    base: { service: 'kursi-api' },
    // Never log secrets, even by accident.
    redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-admission-token"]'],
  });
}
