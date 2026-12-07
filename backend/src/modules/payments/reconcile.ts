import type { Pool } from 'pg';
import { withTransaction } from '../../infra/transaction';
import { processPaymentEvent } from './process-event';

export interface PaymentLookup {
  listOrderPayments(orderId: string): Promise<
    Array<{
      id: string;
      order_id: string;
      amount: number;
      currency: string;
      status: string;
    }>
  >;
}

/** Reconciles a known provider order through the same transaction as webhooks. */
export async function reconcileOrder(
  db: Pool,
  provider: PaymentLookup,
  orderId: string,
): Promise<number> {
  const payments = await provider.listOrderPayments(orderId);
  let handled = 0;
  for (const payment of payments) {
    if (payment.order_id !== orderId)
      throw new Error('Provider returned a payment for another order');
    if (payment.status !== 'captured' && payment.status !== 'failed') continue;
    const outcome = payment.status;
    await withTransaction(db, (tx) =>
      processPaymentEvent(tx, {
        provider: 'razorpay',
        eventId: `reconcile:${payment.id}:${outcome}`,
        orderId,
        paymentId: payment.id,
        amountPaise: payment.amount,
        currency: payment.currency,
        outcome,
      }),
    );
    handled++;
  }
  return handled;
}
