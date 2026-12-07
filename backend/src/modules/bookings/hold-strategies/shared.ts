import { isUniqueViolation } from '../../../infra/pg-errors';
import type { Tx } from '../../../infra/transaction';
import { BookingErrors } from '../errors';
import { transition } from '../state-machine';
import type { HoldRequest, HoldStrategyName } from './types';

export interface SeatRow {
  id: string;
  price_paise: number;
  currency: string;
}

/**
 * Loads the requested seats of this event; with `lock`, takes a row lock on
 * each (SELECT ... FOR UPDATE).
 *
 * ORDER BY id matters for locking: if user X locks [s1, s2] while user Y
 * locks [s2, s1], each could hold one lock and wait for the other forever
 * (a deadlock). Locking in one global order makes that impossible.
 */
export async function loadSeats(
  tx: Tx,
  { eventId, seatIds }: Pick<HoldRequest, 'eventId' | 'seatIds'>,
  { lock }: { lock: boolean },
): Promise<SeatRow[]> {
  const { rows } = await tx.query<SeatRow>(
    `SELECT id, price_paise, currency
     FROM seats
     WHERE event_id = $1 AND id = ANY($2::uuid[])
     ORDER BY id
     ${lock ? 'FOR UPDATE' : ''}`,
    [eventId, seatIds],
  );
  if (rows.length !== seatIds.length) {
    const found = new Set(rows.map((r) => r.id));
    throw BookingErrors.invalidSeats(seatIds.filter((id) => !found.has(id)));
  }
  return rows;
}

/**
 * "Lazy expiry": before deciding whether seats are free, expire any hold that
 * is past its deadline but was not cleaned up yet (the expiry job may be late,
 * or not running at all, e.g. on a sleeping free-tier server).
 *
 * Also expires the user's OWN overdue booking for this event, which would
 * otherwise block them via the one-active-booking-per-user rule.
 *
 * Correctness therefore never depends on background jobs running on time;
 * they only make seats show up as free sooner (guarantee 2).
 */
export async function expireOverdueBlockers(tx: Tx, request: HoldRequest): Promise<void> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT DISTINCT b.id
     FROM bookings b
     WHERE b.event_id = $1
       AND b.status IN ('HELD', 'PAYMENT_PENDING')
       AND b.expires_at <= now()
       AND (
         b.user_id = $3
         OR EXISTS (
           SELECT 1 FROM booking_seats bs
           WHERE bs.booking_id = b.id AND bs.status = 'active' AND bs.seat_id = ANY($2::uuid[])
         )
       )`,
    [request.eventId, request.seatIds, request.userId],
  );
  await transition(
    tx,
    rows.map((r) => r.id),
    ['HELD', 'PAYMENT_PENDING'],
    'EXPIRED',
  );
}

/** Seats among `seatIds` that currently have an active (held or sold) row. */
export async function findTakenSeats(
  tx: Tx,
  { eventId, seatIds }: Pick<HoldRequest, 'eventId' | 'seatIds'>,
): Promise<string[]> {
  const { rows } = await tx.query<{ seat_id: string }>(
    `SELECT seat_id FROM booking_seats
     WHERE event_id = $1 AND seat_id = ANY($2::uuid[]) AND status = 'active'
     ORDER BY seat_id`,
    [eventId, seatIds],
  );
  return rows.map((r) => r.seat_id);
}

/**
 * Inserts the booking and one active booking_seats row per seat.
 *
 * Unique-index violations are translated into client errors:
 *  - booking_seats_one_active           -> someone holds a seat (guarantee 1)
 *  - bookings_one_active_per_user_event -> this user already has a hold
 * The error aborts the transaction, so nothing partial is ever committed.
 */
export async function insertHeldBooking(
  tx: Tx,
  request: HoldRequest,
  seats: SeatRow[],
  strategy: HoldStrategyName,
  requestedBookingId?: string,
): Promise<string> {
  const amount = seats.reduce((sum, s) => sum + s.price_paise, 0);
  try {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO bookings
         (user_id, event_id, status, amount_paise, currency, expires_at, hold_strategy, id)
       VALUES ($1, $2, 'HELD', $3, $4, now() + make_interval(secs => $5), $6, COALESCE($7::uuid, gen_random_uuid()))
       RETURNING id`,
      [
        request.userId,
        request.eventId,
        amount,
        seats[0]?.currency ?? 'INR',
        request.holdSeconds,
        strategy,
        requestedBookingId ?? null,
      ],
    );
    const bookingId = rows[0]!.id;
    await tx.query(
      `INSERT INTO booking_seats (booking_id, seat_id, event_id)
       SELECT $1, seat_id, $2 FROM unnest($3::uuid[]) AS seat_id`,
      [bookingId, request.eventId, request.seatIds],
    );
    return bookingId;
  } catch (err) {
    if (isUniqueViolation(err, 'bookings_one_active_per_user_event')) {
      throw BookingErrors.activeBookingExists();
    }
    throw err;
  }
}
