import type { Pool } from 'pg';
import { AppError } from '../../http/errors';
import { withTransaction } from '../../infra/transaction';
import { transition } from '../bookings/state-machine';

interface ProviderOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
}
export interface OrderProvider {
  findOrder(receipt: string): Promise<ProviderOrder | null>;
  createOrder(amount: number, currency: string, receipt: string): Promise<ProviderOrder>;
}

/** Durable intent first, then provider I/O, then durable provider identity. */
export async function createOrRecoverOrder(
  db: Pool,
  provider: OrderProvider,
  userId: string,
  bookingId: string,
): Promise<ProviderOrder> {
  const intent = await withTransaction(db, async (tx) => {
    const { rows } = await tx.query<{ status: string; amount_paise: number; currency: string }>(
      `SELECT status, amount_paise, currency FROM bookings WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [bookingId, userId],
    );
    const booking = rows[0];
    if (!booking) throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    const deadline = await tx.query<{ expired: boolean }>(
      `SELECT expires_at <= clock_timestamp() AS expired FROM bookings WHERE id = $1`,
      [bookingId],
    );
    if (deadline.rows[0]!.expired || !['HELD', 'PAYMENT_PENDING'].includes(booking.status))
      throw new AppError(
        409,
        'INVALID_BOOKING_STATE',
        'Booking is no longer available for payment',
      );
    const existing = await tx.query<{
      provider: string;
      provider_order_id: string | null;
      receipt: string;
      amount_paise: number;
      currency: string;
    }>(
      `SELECT provider, provider_order_id, receipt, amount_paise, currency FROM payment_orders WHERE booking_id = $1`,
      [bookingId],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].provider !== 'razorpay')
        throw new AppError(
          409,
          'PAYMENT_PROVIDER_CONFLICT',
          'Booking already has a different payment provider',
        );
      return existing.rows[0];
    }
    if (booking.status !== 'HELD')
      throw new AppError(409, 'INVALID_BOOKING_STATE', 'Payment order is unavailable');
    await tx.query(
      `INSERT INTO payment_orders (booking_id, provider, receipt, status, amount_paise, currency)
      VALUES ($1, 'razorpay', $2, 'CREATING', $3, $4)`,
      [bookingId, bookingId, booking.amount_paise, booking.currency],
    );
    await transition(tx, [bookingId], ['HELD'], 'PAYMENT_PENDING');
    await tx.query(
      `UPDATE bookings SET expires_at = clock_timestamp() + interval '8 minutes', hold_extended = true WHERE id = $1`,
      [bookingId],
    );
    return {
      provider: 'razorpay',
      provider_order_id: null,
      receipt: bookingId,
      amount_paise: booking.amount_paise,
      currency: booking.currency,
    };
  });
  if (intent.provider_order_id)
    return {
      id: intent.provider_order_id,
      receipt: intent.receipt,
      amount: intent.amount_paise,
      currency: intent.currency,
    };
  let order: ProviderOrder;
  try {
    order =
      (await provider.findOrder(intent.receipt)) ??
      (await provider.createOrder(intent.amount_paise, intent.currency, intent.receipt));
  } catch {
    throw new AppError(
      503,
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'Payment order is being recovered; retry shortly',
      undefined,
      true,
    );
  }
  if (
    order.receipt !== intent.receipt ||
    order.amount !== intent.amount_paise ||
    order.currency !== intent.currency
  )
    throw new Error('Recovered order does not match the booking');
  const usable = await withTransaction(db, async (tx) => {
    const locked = await tx.query<{ status: string }>(
      `SELECT status FROM bookings WHERE id = $1 FOR UPDATE`,
      [bookingId],
    );
    const deadline = await tx.query<{ expired: boolean }>(
      `SELECT expires_at <= clock_timestamp() AS expired FROM bookings WHERE id = $1`,
      [bookingId],
    );
    const updated = await tx.query(
      `UPDATE payment_orders SET provider_order_id = $2, status = CASE WHEN status = 'CREATING' THEN 'CREATED' ELSE status END, updated_at = now()
      WHERE booking_id = $1 AND provider = 'razorpay' AND (provider_order_id IS NULL OR provider_order_id = $2)`,
      [bookingId, order.id],
    );
    if (!updated.rowCount) throw new Error('Provider order identity conflict');
    return locked.rows[0]?.status === 'PAYMENT_PENDING' && deadline.rows[0]?.expired === false;
  });
  if (!usable)
    throw new AppError(
      409,
      'INVALID_BOOKING_STATE',
      'Booking expired while the payment order was being prepared',
    );
  return order;
}
