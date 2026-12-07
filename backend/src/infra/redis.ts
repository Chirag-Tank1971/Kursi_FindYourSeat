import { Redis } from 'ioredis';
import type { Logger } from './logger';

export function createRedis(url: string, logger: Logger): Redis {
  const redis = new Redis(url, {
    // Fail commands quickly when Redis is down instead of queueing them forever.
    // Strategy B will turn this into a 503 ("fail closed"), see DECISIONS.md D15.
    maxRetriesPerRequest: 2,
    enableOfflineQueue: true,
    connectTimeout: 5_000,
    // Connect on the first command, not at construction. A client that is
    // created but never used then never opens a socket (or leaves timers behind
    // when closed mid-connect). The api's first readiness check connects it.
    lazyConnect: true,
  });
  redis.on('error', (err) => logger.error({ err }, 'redis error'));
  return redis;
}

/**
 * QUIT politely waits for pending replies, but only works on a ready
 * connection. On a client that is still connecting (or reconnecting), QUIT
 * can leave the socket open and keep the process alive, so we drop the
 * connection instead.
 */
export async function closeRedis(redis: Redis): Promise<void> {
  if (redis.status === 'ready') {
    await redis.quit();
  } else {
    redis.disconnect();
  }
}
