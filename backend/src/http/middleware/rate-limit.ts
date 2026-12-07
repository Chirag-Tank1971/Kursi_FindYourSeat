import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Redis } from 'ioredis';
import { AppError } from '../errors';

const script = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
  return {count, redis.call('PTTL', KEYS[1])}
`;

/** Fixed windows are atomic across instances; Redis failure fails closed. */
export function rateLimit(
  redis: Redis,
  scope: string,
  limit: number,
  identity: (req: Parameters<RequestHandler>[0]) => string,
): RequestHandler {
  return async (req, res, next) => {
    const hash = createHash('sha256').update(identity(req)).digest('hex');
    let count: number;
    let ttl: number;
    try {
      const result: unknown = await redis.eval(script, 1, `rate:${scope}:${hash}`, '60000');
      if (!Array.isArray(result) || typeof result[0] !== 'number' || typeof result[1] !== 'number')
        throw new Error('Invalid rate limit response');
      [count, ttl] = [result[0], result[1]];
    } catch {
      return next(
        new AppError(
          503,
          'RATE_LIMIT_UNAVAILABLE',
          'Service temporarily unavailable',
          undefined,
          true,
        ),
      );
    }
    const seconds = Math.max(1, Math.ceil(ttl / 1000));
    res.setHeader('RateLimit-Limit', String(limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - count)));
    res.setHeader('RateLimit-Reset', String(seconds));
    if (count > limit) {
      res.setHeader('Retry-After', String(seconds));
      return next(
        new AppError(429, 'RATE_LIMITED', 'Too many requests; try again later', undefined, true),
      );
    }
    next();
  };
}
