import { isUniqueViolation } from '../../../infra/pg-errors';
import type { Tx } from '../../../infra/transaction';
import { BookingErrors } from '../errors';
import { expireOverdueBlockers, findTakenSeats, insertHeldBooking, loadSeats } from './shared';
import type { HoldRequest, HoldStrategy } from './types';

/**
 * Approach A2: OPTIMISTIC. "Just try it; the database says no if you lost."
 *
 *   1. Check the seats exist (no locks).
 *   2. Expire overdue holds on these seats.
 *   3. INSERT the booking_seats rows. The partial unique index
 *      booking_seats_one_active allows one active row per seat; every other
 *      request gets unique_violation (23505) and returns SEAT_UNAVAILABLE.
 *
 * Detail: if two transactions insert the same seat at the same moment, the
 * second one briefly waits for the first to COMMIT or ROLLBACK (Postgres must
 * know whether the conflicting row will exist). So losers still wait, but
 * only for real conflicts, never for a lock on a seat nobody else wants.
 *
 * Trade-off: no queueing on the seat rows, but losers do work (an insert)
 * that gets rolled back.
 */
export const pgInsertStrategy: HoldStrategy = {
  name: 'pg-insert',

  async hold(tx: Tx, request: HoldRequest): Promise<string> {
    const seats = await loadSeats(tx, request, { lock: false });
    await expireOverdueBlockers(tx, request);

    // A failed statement aborts the whole transaction. The savepoint lets us
    // undo just the failed insert, so we can still ask which seats were taken.
    await tx.query('SAVEPOINT before_insert');
    try {
      return await insertHeldBooking(tx, request, seats, 'pg-insert');
    } catch (err) {
      if (isUniqueViolation(err, 'booking_seats_one_active')) {
        await tx.query('ROLLBACK TO SAVEPOINT before_insert');
        const taken = await findTakenSeats(tx, request);
        throw BookingErrors.seatUnavailable(taken.length > 0 ? taken : request.seatIds);
      }
      throw err;
    }
  },
};
