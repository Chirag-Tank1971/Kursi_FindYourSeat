import { AppError } from '../../http/errors';
import { isUniqueViolation } from '../../infra/pg-errors';
import type { Tx } from '../../infra/transaction';
import { transition } from '../bookings/state-machine';

export interface PaymentEvent {
  provider: 'fake' | 'razorpay';
  eventId: string;
  orderId: string;
  paymentId: string;
  amountPaise: number;
  currency: string;
  outcome: 'captured' | 'failed';
}

/** The event marker and all business changes must commit in the same transaction. */
export async function processPaymentEvent(
  tx: Tx,
  event: PaymentEvent,
): Promise<{ duplicate: boolean }> {
  const inserted = await tx.query(
    `INSERT INTO webhook_events (provider, provider_event_id, payload) VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [event.provider, event.eventId, JSON.stringify(event)],
  );
  if (!inserted.rowCount) return { duplicate: true };

  const { rows } = await tx.query<{
    id: string;
    booking_id: string;
    amount_paise: number;
    currency: string;
    status: string;
  }>(
    `SELECT o.id, o.booking_id, o.amount_paise, o.currency, b.status
     FROM payment_orders o JOIN bookings b ON b.id = o.booking_id
     WHERE o.provider = $1 AND o.provider_order_id = $2 FOR UPDATE OF b`,
    [event.provider, event.orderId],
  );
  const order = rows[0];
  if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Payment order not found');
  const deadline = await tx.query<{ expired: boolean }>(
    `SELECT expires_at <= clock_timestamp() AS expired FROM bookings WHERE id = $1`,
    [order.booking_id],
  );
  if (order.amount_paise !== event.amountPaise || order.currency !== event.currency) {
    throw new AppError(
      400,
      'PAYMENT_MISMATCH',
      'Payment amount or currency does not match the order',
    );
  }
  const prior = await tx.query<{ id: string; order_id: string; status: string }>(
    `SELECT id, order_id, status FROM payments WHERE provider = $1 AND provider_payment_id = $2 FOR UPDATE`,
    [event.provider, event.paymentId],
  );
  const previous = prior.rows[0];
  if (previous && previous.order_id !== order.id)
    throw new AppError(409, 'PAYMENT_CONFLICT', 'Payment belongs to another order');
  if (previous && (previous.status !== 'FAILED' || event.outcome === 'failed'))
    return { duplicate: true };
  const payment = previous
    ? await tx.query<{ id: string }>(
        `UPDATE payments SET status = 'CAPTURED', updated_at = now() WHERE id = $1 RETURNING id`,
        [previous.id],
      )
    : await tx.query<{ id: string }>(
        `INSERT INTO payments (order_id, provider, provider_payment_id, status, amount_paise, currency)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          order.id,
          event.provider,
          event.paymentId,
          event.outcome === 'captured' ? 'CAPTURED' : 'FAILED',
          event.amountPaise,
          event.currency,
        ],
      );
  if (event.outcome === 'failed') return { duplicate: false };

  let status = order.status;
  if (deadline.rows[0]!.expired && ['HELD', 'PAYMENT_PENDING'].includes(status)) {
    await transition(tx, [order.booking_id], [status as 'HELD' | 'PAYMENT_PENDING'], 'EXPIRED');
    status = 'EXPIRED';
  }
  let refund = false;
  if (status === 'HELD') {
    await transition(tx, [order.booking_id], ['HELD'], 'PAYMENT_PENDING');
    await transition(tx, [order.booking_id], ['PAYMENT_PENDING'], 'CONFIRMED');
  } else if (status === 'PAYMENT_PENDING') {
    await transition(tx, [order.booking_id], ['PAYMENT_PENDING'], 'CONFIRMED');
  } else if (status === 'EXPIRED') {
    await tx.query('SAVEPOINT late_capture');
    try {
      await transition(tx, [order.booking_id], ['EXPIRED'], 'CONFIRMED');
    } catch (err) {
      if (!isUniqueViolation(err, 'booking_seats_one_active')) throw err;
      await tx.query('ROLLBACK TO SAVEPOINT late_capture');
      await transition(tx, [order.booking_id], ['EXPIRED'], 'REFUND_PENDING');
      refund = true;
    }
  } else {
    refund = true;
  }
  await tx.query(`UPDATE payment_orders SET status = 'PAID', updated_at = now() WHERE id = $1`, [
    order.id,
  ]);
  if (refund) {
    const paymentId = payment.rows[0]!.id;
    await tx.query(
      `UPDATE payments SET status = 'REFUND_PENDING', updated_at = now() WHERE id = $1`,
      [paymentId],
    );
    const result = await tx.query<{ id: string }>(
      `INSERT INTO refunds (payment_id, status, reason) VALUES ($1, 'PENDING', $2) RETURNING id`,
      [paymentId, status === 'CONFIRMED' ? 'duplicate_payment' : 'seat_unavailable'],
    );
    await tx.query(`INSERT INTO outbox (type, payload) VALUES ('refund.requested', $1)`, [
      JSON.stringify({ refundId: result.rows[0]!.id }),
    ]);
  } else {
    await tx.query(`INSERT INTO outbox (type, payload) VALUES ('email.booking_confirmed', $1)`, [
      JSON.stringify({ bookingId: order.booking_id }),
    ]);
  }
  return { duplicate: false };
}
