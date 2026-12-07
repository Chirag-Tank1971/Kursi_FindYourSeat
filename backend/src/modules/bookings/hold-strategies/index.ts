import { pgInsertStrategy } from './pg-insert';
import { pgLockStrategy } from './pg-lock';
import type { HoldStrategy, HoldStrategyName } from './types';

const strategies: Record<HoldStrategyName, HoldStrategy> = {
  'pg-lock': pgLockStrategy,
  'pg-insert': pgInsertStrategy,
};

/** Picks the approach from config (HOLD_STRATEGY), so A1/A2/B can be benchmarked. */
export function getHoldStrategy(name: HoldStrategyName): HoldStrategy {
  return strategies[name];
}

export type { HoldStrategy, HoldStrategyName } from './types';
