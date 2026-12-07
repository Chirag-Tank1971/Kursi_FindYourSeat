import { isUniqueViolation } from '../../../infra/pg-errors';
import type { Tx } from '../../../infra/transaction';
import { BookingErrors } from '../errors';
import { expireOverdueBlockers, findTakenSeats, insertHeldBooking, loadSeats } from './shared';
import type { HoldRequest, HoldStrategy } from './types';

/**
 * Approach A1: PESSIMISTIC locking. "Lock the door, then look inside."
 *
 *   1. SELECT ... FOR UPDATE on the seat rows (in id order: no deadlocks).
 *      A second request for the same seat WAITS here until the first one
 *      commits or rolls back (at most lock_timeout = 2 s, then SEAT_BUSY).
 *   2. Expire overdue holds on these seats.
 *   3. Check that no seat has an active row.
 *   4. Insert the booking.
 *
 * Why step 3 sees the winner's booking even though it waited: Postgres runs
 * at READ COMMITTED, where EVERY statement takes a fresh snapshot. The check
 * runs after the lock is granted, i.e. after the winner committed, so it sees
 * the winner's rows. (Under REPEATABLE READ this pattern would need care.)
 *
 * Trade-off: contenders queue up one by one (more latency under contention),
 * but no transaction does work that is thrown away.
 */
export const pgLockStrategy: HoldStrategy = {
  name: 'pg-lock',

  async hold(tx: Tx, request: HoldRequest): Promise<string> {
    const seats = await loadSeats(tx, request, { lock: true });
    await expireOverdueBlockers(tx, request);

    const taken = await findTakenSeats(tx, request);
    if (taken.length > 0) throw BookingErrors.seatUnavailable(taken);

    try {
      return await insertHeldBooking(tx, request, seats, 'pg-lock');
    } catch (err) {
      // Unreachable while every writer locks seats first. If a writer that
      // does not lock (A2, a bug, a manual SQL session) raced us, the unique
      // index still stops the double booking: the safety net at work.
      if (isUniqueViolation(err, 'booking_seats_one_active')) {
        throw BookingErrors.seatUnavailable(request.seatIds);
      }
      throw err;
    }
  },
};
