import type { Pool } from 'pg';
import type { Logger } from '../infra/logger';
import { processRazorpayRefund, type RefundProvider } from './process-razorpay-refund';
import { reconcileOrder, type PaymentLookup } from '../modules/payments/reconcile';
import type { OrderProvider } from '../modules/payments/razorpay-order';

export type PaymentMaintenanceProvider = RefundProvider &
  PaymentLookup &
  Pick<OrderProvider, 'findOrder'>;

/** Bounded maintenance; jobs are idempotent and do not hold locks over provider I/O. */
export async function runPaymentMaintenance(
  db: Pool,
  provider: PaymentMaintenanceProvider,
  logger: Logger,
): Promise<void> {
  const { rows } = await db.query<{
    id: string;
    provider_order_id: string | null;
    receipt: string;
    amount_paise: number;
    currency: string;
  }>(
    `SELECT id, provider_order_id, receipt, amount_paise, currency FROM payment_orders
     WHERE provider = 'razorpay' AND status IN ('CREATING', 'CREATED')
       AND updated_at <= clock_timestamp() - interval '2 minutes'
     ORDER BY updated_at, id LIMIT 20`,
  );
  for (const row of rows) {
    try {
      let orderId = row.provider_order_id;
      if (!orderId) {
        const recovered = await provider.findOrder(row.receipt);
        if (recovered) {
          if (
            recovered.receipt !== row.receipt ||
            recovered.amount !== row.amount_paise ||
            recovered.currency !== row.currency
          )
            throw new Error('Recovered order does not match persisted intent');
          const saved = await db.query<{ provider_order_id: string }>(
            `UPDATE payment_orders SET provider_order_id = $2,
             status = CASE WHEN status = 'CREATING' THEN 'CREATED' ELSE status END, updated_at = now()
             WHERE id = $1 AND (provider_order_id IS NULL OR provider_order_id = $2) RETURNING provider_order_id`,
            [row.id, recovered.id],
          );
          if (!saved.rowCount) throw new Error('Recovered order identity conflict');
          orderId = recovered.id;
        }
      }
      if (orderId) await reconcileOrder(db, provider, orderId);
      await db.query(
        `UPDATE payment_orders SET updated_at = now() WHERE id = $1 AND status IN ('CREATING', 'CREATED')`,
        [row.id],
      );
    } catch (err) {
      logger.error({ err, orderId: row.id }, 'payment reconciliation failed');
      await db.query(
        `UPDATE payment_orders SET updated_at = now() WHERE id = $1 AND status IN ('CREATING', 'CREATED')`,
        [row.id],
      );
    }
  }
  for (let i = 0; i < 20; i++) {
    try {
      if (!(await processRazorpayRefund(db, provider))) break;
    } catch (err) {
      logger.error({ err }, 'refund processing failed; will retry');
    }
  }
}
