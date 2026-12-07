import type { Pool } from 'pg';
import { withTransaction } from '../infra/transaction';
import { processRefundEvent } from '../modules/payments/process-refund-event';

export interface RefundProvider {
  refund(
    paymentId: string,
    amount: number,
    refundId: string,
  ): Promise<{
    id: string;
    payment_id: string;
    amount: number;
    status: 'pending' | 'processed' | 'failed';
  }>;
}

/** Claim one row briefly. External I/O occurs outside the database transaction. */
export async function processRazorpayRefund(db: Pool, provider: RefundProvider): Promise<boolean> {
  const item = await withTransaction(db, async (tx) => {
    const { rows } = await tx.query<{
      outbox_id: string;
      refund_id: string;
      payment_id: string;
      amount_paise: number;
      status: string;
      attempts: number;
    }>(
      `WITH candidate AS (
         SELECT o.id FROM outbox o JOIN refunds r ON r.id::text = o.payload->>'refundId'
         JOIN payments p ON p.id = r.payment_id
         WHERE o.type = 'refund.requested' AND o.processed_at IS NULL AND o.dead_at IS NULL
           AND o.next_attempt_at <= now() AND p.provider = 'razorpay'
         ORDER BY o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED
       ), claimed AS (
         UPDATE outbox o SET attempts = o.attempts + 1, next_attempt_at = clock_timestamp() + interval '1 minute'
         FROM candidate c WHERE o.id = c.id RETURNING o.id, o.payload, o.attempts
       )
       SELECT c.id AS outbox_id, c.attempts, r.id AS refund_id, p.provider_payment_id AS payment_id,
              p.amount_paise, r.status
       FROM claimed c JOIN refunds r ON r.id::text = c.payload->>'refundId'
       JOIN payments p ON p.id = r.payment_id`,
    );
    return rows[0];
  });
  if (!item) return false;

  try {
    const refund =
      item.status === 'PENDING'
        ? await provider.refund(item.payment_id, item.amount_paise, item.refund_id)
        : null;
    if (refund && (refund.payment_id !== item.payment_id || refund.amount !== item.amount_paise)) {
      throw new Error('Refund response mismatch');
    }
    await withTransaction(db, async (tx) => {
      const claim = await tx.query(
        `SELECT id FROM outbox WHERE id = $1 AND attempts = $2
        AND processed_at IS NULL AND dead_at IS NULL FOR UPDATE`,
        [item.outbox_id, item.attempts],
      );
      if (!claim.rowCount) return; // A later worker owns the lease.
      const current = await tx.query<{ status: string; provider_refund_id: string | null }>(
        `SELECT status, provider_refund_id FROM refunds WHERE id = $1`,
        [item.refund_id],
      );
      const state = current.rows[0];
      if (!state) throw new Error('Refund disappeared');
      if (state.status === 'PROCESSED') {
        await tx.query(`UPDATE outbox SET processed_at = now() WHERE id = $1`, [item.outbox_id]);
        return;
      }
      if (state.status === 'FAILED') {
        await tx.query(
          `UPDATE outbox SET dead_at = now(), last_error = 'Provider reported refund failure' WHERE id = $1`,
          [item.outbox_id],
        );
        return;
      }
      if (!refund) throw new Error('Refund state changed during processing');
      if (state.provider_refund_id && state.provider_refund_id !== refund.id)
        throw new Error('Provider refund identity conflict');
      await tx.query(
        `UPDATE refunds SET provider_refund_id = $2, updated_at = now() WHERE id = $1`,
        [item.refund_id, refund.id],
      );
      if (refund.status === 'pending') return;
      await processRefundEvent(tx, {
        eventId: `refund-result:${refund.id}:${refund.status}`,
        providerRefundId: refund.id,
        providerPaymentId: refund.payment_id,
        amountPaise: refund.amount,
        outcome: refund.status,
      });
      await tx.query(
        `UPDATE outbox SET processed_at = CASE WHEN $2 = 'processed' THEN now() ELSE NULL END,
        dead_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END WHERE id = $1`,
        [item.outbox_id, refund.status],
      );
    });
  } catch (err) {
    // The provider may have accepted the request. Retry with the same refund ID.
    await db.query(
      `UPDATE outbox SET next_attempt_at = clock_timestamp() + interval '5 seconds', last_error = 'Refund attempt failed'
      WHERE id = $1 AND attempts = $2 AND processed_at IS NULL AND dead_at IS NULL`,
      [item.outbox_id, item.attempts],
    );
    throw err;
  }
  return true;
}
