import { randomUUID } from 'node:crypto';
import { AppError } from '../../http/errors';
import type { Tx } from '../../infra/transaction';
import { transition } from '../bookings/state-machine';
import { processPaymentEvent } from './process-event';

/** Local-only fake order. The caller owns the transaction and idempotency key. */
export async function startFakePayment(
  tx: Tx,
  userId: string,
  bookingId: string,
): Promise<unknown> {
  const { rows } = await tx.query<{
    status: string;
    amount_paise: number;
    currency: string;
    expires_at: Date;
  }>(
    `SELECT status, amount_paise, currency, expires_at
     FROM bookings WHERE id = $1 AND user_id = $2 FOR UPDATE`,
    [bookingId, userId],
  );
  const booking = rows[0];
  if (!booking) throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
  // Evaluate the database clock after acquiring the row lock; it may have
  // expired while this transaction waited for another actor.
  const deadline = await tx.query<{ expired: boolean }>(
    `SELECT expires_at <= clock_timestamp() AS expired FROM bookings WHERE id = $1`,
    [bookingId],
  );
  if (deadline.rows[0]!.expired || !['HELD', 'PAYMENT_PENDING'].includes(booking.status)) {
    throw new AppError(409, 'INVALID_BOOKING_STATE', 'Booking is no longer available for payment');
  }
  const existing = await tx.query<{
    provider_order_id: string;
    amount_paise: number;
    currency: string;
  }>(
    `SELECT provider_order_id, amount_paise, currency FROM payment_orders WHERE booking_id = $1 AND provider = 'fake'`,
    [bookingId],
  );
  if (existing.rows[0])
    return {
      orderId: existing.rows[0].provider_order_id,
      amountPaise: existing.rows[0].amount_paise,
      currency: existing.rows[0].currency,
      expiresAt: booking.expires_at.toISOString(),
    };
  if (booking.status !== 'HELD')
    throw new AppError(409, 'INVALID_BOOKING_STATE', 'Payment order is unavailable');
  const orderId = `fake_${randomUUID()}`;
  await tx.query(
    `INSERT INTO payment_orders (booking_id, provider, provider_order_id, receipt, status, amount_paise, currency)
    VALUES ($1, 'fake', $2, $5, 'CREATED', $3, $4)`,
    [bookingId, orderId, booking.amount_paise, booking.currency, bookingId],
  );
  await transition(tx, [bookingId], ['HELD'], 'PAYMENT_PENDING');
  const extended = await tx.query<{ expires_at: Date }>(
    `UPDATE bookings SET expires_at = now() + interval '8 minutes', hold_extended = true WHERE id = $1 RETURNING expires_at`,
    [bookingId],
  );
  return {
    orderId,
    amountPaise: booking.amount_paise,
    currency: booking.currency,
    expiresAt: extended.rows[0]!.expires_at.toISOString(),
  };
}

/** Simulated capture: no external funds are involved. Never mounted in production. */
export async function simulateFakePayment(
  tx: Tx,
  userId: string,
  orderId: string,
  outcome: 'captured' | 'failed',
): Promise<unknown> {
  const { rows } = await tx.query<{
    id: string;
    booking_id: string;
    amount_paise: number;
    currency: string;
    status: string;
  }>(
    `SELECT o.id, o.booking_id, o.amount_paise, o.currency, b.status
     FROM payment_orders o JOIN bookings b ON b.id = o.booking_id
     WHERE o.provider = 'fake' AND o.provider_order_id = $1 AND b.user_id = $2 FOR UPDATE OF b`,
    [orderId, userId],
  );
  const order = rows[0];
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Payment order not found');
  if (!['PAYMENT_PENDING', 'EXPIRED'].includes(order.status))
    throw new AppError(409, 'INVALID_BOOKING_STATE', 'Booking is no longer awaiting payment');
  const paymentId = `fakepay_${randomUUID()}`;
  await processPaymentEvent(tx, {
    provider: 'fake',
    eventId: `fakeevt_${randomUUID()}`,
    orderId,
    paymentId,
    amountPaise: order.amount_paise,
    currency: order.currency,
    outcome,
  });
  return { paymentId, outcome, bookingId: order.booking_id };
}
