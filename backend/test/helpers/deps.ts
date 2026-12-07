import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { loadConfig } from '../../src/config/env';
import { createPool } from '../../src/infra/db';
import { createLogger } from '../../src/infra/logger';
import { closeRedis, createRedis } from '../../src/infra/redis';

export interface TestDeps {
  db: Pool;
  redis: Redis;
  logger: ReturnType<typeof createLogger>;
  close: () => Promise<void>;
}

/** Real Postgres + Redis connections for integration tests. */
export function createTestDeps(): TestDeps {
  const config = loadConfig();
  const logger = createLogger(config);
  const db = createPool(config, logger);
  const redis = createRedis(config.REDIS_URL, logger);
  return {
    db,
    redis,
    logger,
    close: async () => {
      await Promise.all([db.end(), closeRedis(redis)]);
    },
  };
}

/** Wipes all data but keeps the schema. CASCADE follows foreign keys. */
export async function resetDatabase(db: Pool): Promise<void> {
  await db.query('TRUNCATE events, seats RESTART IDENTITY CASCADE');
}
