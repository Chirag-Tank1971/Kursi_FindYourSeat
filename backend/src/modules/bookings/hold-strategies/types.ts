import type { Tx } from '../../../infra/transaction';

export type HoldStrategyName = 'pg-lock' | 'pg-insert' | 'redis';

export interface HoldRequest {
  userId: string;
  eventId: string;
  /** Distinct and sorted (the service guarantees it). */
  seatIds: string[];
  holdSeconds: number;
}

/**
 * One way of turning "user wants these seats" into a held booking, all or
 * nothing. Implementations run inside the caller's transaction and either
 * return the new booking id or throw a BookingErrors.* error.
 */
export interface HoldStrategy {
  readonly name: HoldStrategyName;
  hold(tx: Tx, request: HoldRequest): Promise<string>;
}
