import { pgInsertStrategy } from './pg-insert';
import { pgLockStrategy } from './pg-lock';
import type { HoldStrategy, HoldStrategyName } from './types';
import type { Redis } from 'ioredis';
import { redisStrategy } from './redis';

const strategies: Record<Exclude<HoldStrategyName, 'redis'>, HoldStrategy> = {
  'pg-lock': pgLockStrategy,
  'pg-insert': pgInsertStrategy,
};

/** Picks the approach from config (HOLD_STRATEGY), so A1/A2/B can be benchmarked. */
export function getHoldStrategy(name: HoldStrategyName, redis: Redis): HoldStrategy {
  return name === 'redis' ? redisStrategy(redis) : strategies[name];
}

export type { HoldStrategy, HoldStrategyName } from './types';
