import { AppError } from '../../http/errors';
import type { Tx } from '../../infra/transaction';
import { transition } from '../bookings/state-machine';

export interface RefundEvent {
  eventId: string;
  providerRefundId: string;
  providerPaymentId: string;
  amountPaise: number;
  outcome: 'processed' | 'failed';
}

/** Complete a provider refund and its deduplication marker atomically. */
export async function processRefundEvent(tx: Tx, event: RefundEvent): Promise<void> {
  const inserted = await tx.query(
    `INSERT INTO webhook_events (provider, provider_event_id, payload) VALUES ('razorpay', $1, $2)
     ON CONFLICT DO NOTHING`,
    [event.eventId, JSON.stringify(event)],
  );
  if (!inserted.rowCount) return;
  const { rows } = await tx.query<{
    refund_id: string;
    payment_id: string;
    booking_id: string;
    amount_paise: number;
    status: string;
  }>(
    `SELECT r.id AS refund_id, p.id AS payment_id, po.booking_id, p.amount_paise, r.status
     FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN payment_orders po ON po.id = p.order_id
     JOIN bookings b ON b.id = po.booking_id
     WHERE p.provider = 'razorpay' AND p.provider_payment_id = $1 AND r.provider_refund_id = $2
     FOR UPDATE OF b, r`,
    [event.providerPaymentId, event.providerRefundId],
  );
  const refund = rows[0];
  if (!refund) throw new AppError(404, 'REFUND_NOT_FOUND', 'Refund not found');
  if (refund.amount_paise !== event.amountPaise)
    throw new AppError(400, 'REFUND_MISMATCH', 'Refund amount does not match');
  // Do not let an out-of-order failure overwrite a completed refund.
  if (refund.status === 'PROCESSED') return;
  if (event.outcome === 'failed') {
    await tx.query(`UPDATE refunds SET status = 'FAILED', updated_at = now() WHERE id = $1`, [
      refund.refund_id,
    ]);
    return;
  }
  await tx.query(`UPDATE refunds SET status = 'PROCESSED', updated_at = now() WHERE id = $1`, [
    refund.refund_id,
  ]);
  await tx.query(`UPDATE payments SET status = 'REFUNDED', updated_at = now() WHERE id = $1`, [
    refund.payment_id,
  ]);
  const pending = await tx.query(
    `SELECT 1 FROM refunds r JOIN payments p ON p.id = r.payment_id
     JOIN payment_orders po ON po.id = p.order_id WHERE po.booking_id = $1 AND r.status <> 'PROCESSED' LIMIT 1`,
    [refund.booking_id],
  );
  if (pending.rowCount === 0)
    await transition(tx, [refund.booking_id], ['REFUND_PENDING'], 'REFUNDED');
}
