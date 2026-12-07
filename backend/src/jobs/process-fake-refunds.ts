import type { Pool } from 'pg';
import { withTransaction } from '../infra/transaction';
import { transition } from '../modules/bookings/state-machine';

/** Process only simulated refunds; real provider refunds require their own adapter. */
export async function processFakeRefunds(db: Pool, batchSize = 20): Promise<number> {
  return withTransaction(db, async (tx) => {
    const { rows } = await tx.query<{
      outbox_id: string;
      refund_id: string;
      payment_id: string;
      booking_id: string;
    }>(
      `SELECT o.id AS outbox_id, r.id AS refund_id, p.id AS payment_id, po.booking_id
       FROM outbox o JOIN refunds r ON r.id::text = o.payload->>'refundId'
       JOIN payments p ON p.id = r.payment_id
       JOIN payment_orders po ON po.id = p.order_id
       WHERE o.type = 'refund.requested' AND o.processed_at IS NULL AND o.dead_at IS NULL
         AND o.next_attempt_at <= now() AND p.provider = 'fake'
       ORDER BY o.id LIMIT $1 FOR UPDATE OF o SKIP LOCKED`,
      [batchSize],
    );
    for (const row of rows) {
      await tx.query(`SELECT id FROM bookings WHERE id = $1 FOR UPDATE`, [row.booking_id]);
      await tx.query(
        `UPDATE refunds SET status = 'PROCESSED', provider_refund_id = $2, updated_at = now() WHERE id = $1`,
        [row.refund_id, `fake_refund_${row.refund_id}`],
      );
      await tx.query(`UPDATE payments SET status = 'REFUNDED', updated_at = now() WHERE id = $1`, [
        row.payment_id,
      ]);
      const pending = await tx.query(
        `SELECT 1 FROM refunds r JOIN payments p ON p.id = r.payment_id
         JOIN payment_orders po ON po.id = p.order_id
         WHERE po.booking_id = $1 AND r.status <> 'PROCESSED' LIMIT 1`,
        [row.booking_id],
      );
      if (pending.rowCount === 0)
        await transition(tx, [row.booking_id], ['REFUND_PENDING'], 'REFUNDED');
      await tx.query(
        `UPDATE outbox SET processed_at = now(), attempts = attempts + 1 WHERE id = $1`,
        [row.outbox_id],
      );
    }
    return rows.length;
  });
}
