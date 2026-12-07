import type { Tx } from '../../infra/transaction';

export const BOOKING_STATUSES = [
  'HELD',
  'PAYMENT_PENDING',
  'CONFIRMED',
  'EXPIRED',
  'CANCELLED',
  'REFUND_PENDING',
  'REFUNDED',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/**
 * Every legal status change, in ONE place.
 *
 *   HELD ──pay──► PAYMENT_PENDING ──webhook──► CONFIRMED
 *    │ │                 │
 *    │ └─timeout─► EXPIRED ◄─timeout─┘
 *    └─cancel──► CANCELLED
 *   EXPIRED ──late payment, seats still free──► CONFIRMED
 *   EXPIRED ──late payment, seats taken──────► REFUND_PENDING ──► REFUNDED
 *
 * A payment FAILURE is deliberately not a transition: the user can retry
 * while the hold lasts (DECISIONS.md D5).
 */
export const ALLOWED_TRANSITIONS: Readonly<Record<BookingStatus, readonly BookingStatus[]>> = {
  HELD: ['PAYMENT_PENDING', 'EXPIRED', 'CANCELLED'],
  PAYMENT_PENDING: ['CONFIRMED', 'EXPIRED'],
  EXPIRED: ['CONFIRMED', 'REFUND_PENDING'],
  CONFIRMED: [],
  CANCELLED: [],
  REFUND_PENDING: ['REFUNDED'],
  REFUNDED: [],
};

/** Statuses in which the booking holds or owns its seats. */
export const SEAT_HOLDING_STATUSES: readonly BookingStatus[] = [
  'HELD',
  'PAYMENT_PENDING',
  'CONFIRMED',
];

export function canTransition(from: BookingStatus, to: BookingStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** A programming error: code asked for a transition the rules forbid. */
export class IllegalTransitionError extends Error {
  constructor(from: BookingStatus, to: BookingStatus) {
    super(`Illegal booking transition ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

/**
 * Moves bookings from one of `from` to `to`, atomically and race-safely.
 *
 * The UPDATE is conditional (`WHERE status = ANY(from)`). If two actors race
 * (e.g. the expiry job and a payment webhook), Postgres row locks make one
 * wait; when it continues it re-checks the WHERE clause, matches nothing,
 * and gets 0 rows back. The caller learns it lost the race instead of
 * silently overwriting the winner's result.
 *
 * Seats follow the booking in the SAME transaction: leaving a seat-holding
 * status releases the booking's seats, entering one re-activates them (the
 * partial unique index then guarantees nobody else took them meanwhile).
 *
 * @returns the ids that were actually transitioned.
 */
export async function transition(
  tx: Tx,
  bookingIds: readonly string[],
  from: readonly BookingStatus[],
  to: BookingStatus,
): Promise<string[]> {
  for (const source of from) {
    if (!canTransition(source, to)) throw new IllegalTransitionError(source, to);
  }
  const holding = from.map((s) => SEAT_HOLDING_STATUSES.includes(s));
  if (holding.some((h) => h !== holding[0])) {
    // Seats would need different handling per row; split into two calls.
    throw new Error('transition(): `from` must not mix seat-holding and non-holding statuses');
  }
  if (bookingIds.length === 0) return [];

  const { rows } = await tx.query<{ id: string }>(
    `UPDATE bookings
     SET status = $3, version = version + 1, updated_at = now()
     WHERE id = ANY($1::uuid[]) AND status = ANY($2::text[])
     RETURNING id`,
    [bookingIds, from, to],
  );
  const changed = rows.map((r) => r.id);
  if (changed.length === 0) return changed;

  const wasHolding = holding[0] === true;
  const isHolding = SEAT_HOLDING_STATUSES.includes(to);
  if (wasHolding && !isHolding) {
    await tx.query(
      `UPDATE booking_seats SET status = 'released'
       WHERE booking_id = ANY($1::uuid[]) AND status = 'active'`,
      [changed],
    );
  } else if (!wasHolding && isHolding) {
    // e.g. EXPIRED -> CONFIRMED after a late payment (Phase 4). Throws 23505
    // if someone else holds a seat now; the caller then refunds instead.
    await tx.query(
      `UPDATE booking_seats SET status = 'active'
       WHERE booking_id = ANY($1::uuid[]) AND status = 'released'`,
      [changed],
    );
  }
  return changed;
}
