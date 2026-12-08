import type { Pool } from 'pg';
import { isPgError, PG } from '../../infra/pg-errors';
import type { Tx } from '../../infra/transaction';
import { BookingErrors } from './errors';
import type { HoldStrategy } from './hold-strategies';
import { type BookingStatus, transition } from './state-machine';

export interface BookingSeatView {
  id: string;
  section: string;
  row: string;
  number: number;
  pricePaise: number;
}

export interface BookingView {
  id: string;
  eventId: string;
  /** Effective status: an overdue hold reads as EXPIRED even before cleanup. */
  status: BookingStatus;
  expiresAt: string;
  amountPaise: number;
  currency: string;
  holdStrategy: string;
  createdAt: string;
  seats: BookingSeatView[];
}

interface BookingServiceDeps {
  db: Pool;
  strategy: HoldStrategy;
  holdSeconds: number;
  requireAdmission: (userId: string, eventId: string, token: string | undefined) => Promise<void>;
}

export class BookingService {
  constructor(private readonly deps: BookingServiceDeps) {}

  /** Holds all requested seats or none. Runs inside the caller's transaction. */
  async holdSeats(
    tx: Tx,
    userId: string,
    input: { eventId: string; seatIds: string[] },
    admissionToken?: string,
  ): Promise<BookingView> {
    const seatIds = [...new Set(input.seatIds)].sort();

    const { rows } = await tx.query<{ on_sale: boolean; max_seats: number; high_demand: boolean }>(
      `SELECT status = 'on_sale' AND sale_opens_at <= now() AND starts_at > now() AS on_sale,
              max_seats_per_booking AS max_seats, high_demand
       FROM events WHERE id = $1 FOR SHARE`,
      [input.eventId],
    );
    const event = rows[0];
    if (!event) throw BookingErrors.eventNotFound();
    if (!event.on_sale) throw BookingErrors.saleNotOpen();
    if (seatIds.length > event.max_seats) throw BookingErrors.tooManySeats(event.max_seats);
    if (event.high_demand) await this.deps.requireAdmission(userId, input.eventId, admissionToken);

    let bookingId: string;
    try {
      bookingId = await this.deps.strategy.hold(tx, {
        userId,
        eventId: input.eventId,
        seatIds,
        holdSeconds: this.deps.holdSeconds,
      });
    } catch (err) {
      // Waited too long for a lock (lock_timeout), or Postgres broke a
      // deadlock: heavy contention right now. Temporary, so retryable.
      if (isPgError(err, PG.LOCK_NOT_AVAILABLE) || isPgError(err, PG.DEADLOCK_DETECTED)) {
        throw BookingErrors.seatBusy();
      }
      throw err;
    }

    const view = await loadBookingView(tx, bookingId);
    if (!view) throw new Error(`booking ${bookingId} vanished inside its own transaction`);
    return view;
  }

  /** Owner-only. Someone else's booking is reported as "not found", not "forbidden", to avoid revealing it exists. */
  async getBooking(userId: string, bookingId: string): Promise<BookingView> {
    const view = await loadBookingView(this.deps.db, bookingId, userId);
    if (!view) throw BookingErrors.bookingNotFound();
    return view;
  }

  /** Releases a held booking. Cancelling twice returns the cancelled booking (idempotent). */
  async cancel(tx: Tx, userId: string, bookingId: string): Promise<BookingView> {
    const current = await loadBookingView(tx, bookingId, userId);
    if (!current) throw BookingErrors.bookingNotFound();

    const changed = await transition(tx, [bookingId], ['HELD'], 'CANCELLED');
    if (changed.length === 0) {
      const after = await loadBookingView(tx, bookingId, userId);
      if (after?.status === 'CANCELLED') return after;
      throw BookingErrors.invalidState(after?.status ?? current.status);
    }
    const view = await loadBookingView(tx, bookingId, userId);
    return view!;
  }
}

/** Reads a booking with its seats. With `userId`, only that user's booking. */
async function loadBookingView(
  db: Pool | Tx,
  bookingId: string,
  userId?: string,
): Promise<BookingView | null> {
  const { rows } = await db.query<{
    id: string;
    event_id: string;
    status: BookingStatus;
    expires_at: Date;
    amount_paise: number;
    currency: string;
    hold_strategy: string;
    created_at: Date;
    seats: BookingSeatView[];
  }>(
    `SELECT b.id, b.event_id, b.amount_paise, b.currency, b.hold_strategy,
            b.expires_at, b.created_at,
            CASE WHEN b.status IN ('HELD', 'PAYMENT_PENDING') AND b.expires_at <= now()
                 THEN 'EXPIRED' ELSE b.status END AS status,
            COALESCE(json_agg(json_build_object(
                'id', s.id, 'section', s.section, 'row', s.row_label,
                'number', s.seat_number, 'pricePaise', s.price_paise, 'category', s.category)
              ORDER BY s.section, s.row_label, s.seat_number), '[]') AS seats
     FROM bookings b
     JOIN booking_seats bs ON bs.booking_id = b.id
     JOIN seats s ON s.id = bs.seat_id
     WHERE b.id = $1 AND ($2::uuid IS NULL OR b.user_id = $2)
     GROUP BY b.id`,
    [bookingId, userId ?? null],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    status: row.status,
    expiresAt: row.expires_at.toISOString(),
    amountPaise: row.amount_paise,
    currency: row.currency,
    holdStrategy: row.hold_strategy,
    createdAt: row.created_at.toISOString(),
    seats: row.seats,
  };
}
