import express, { Router } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { withTransaction } from '../../infra/transaction';
import { processPaymentEvent } from '../../modules/payments/process-event';
import { processRefundEvent } from '../../modules/payments/process-refund-event';
import { verifyWebhookSignature } from '../../modules/payments/webhook-signature';
import { AppError } from '../errors';
import { publishSeatChange } from '../../modules/seat-stream/seat-stream';

const paymentEvent = z.object({
  event: z.enum(['payment.captured', 'payment.failed']),
  payload: z.object({
    payment: z.object({
      entity: z.object({
        id: z.string().min(1).max(255),
        order_id: z.string().min(1).max(255),
        amount: z.number().int().positive(),
        currency: z.string().length(3),
      }),
    }),
  }),
});
const refundEvent = z.object({
  event: z.enum(['refund.processed', 'refund.failed']),
  payload: z.object({
    refund: z.object({
      entity: z.object({
        id: z.string().min(1).max(255),
        payment_id: z.string().min(1).max(255),
        amount: z.number().int().positive(),
      }),
    }),
  }),
});

/** Must be mounted before express.json so the signature covers the original bytes. */
export function razorpayWebhookRouter(db: Pool, redis: Redis, secret: string): Router {
  const router = Router();
  router.post(
    '/webhooks/razorpay',
    express.raw({ type: 'application/json', limit: '100kb' }),
    async (req, res) => {
      const body: unknown = req.body;
      if (
        !Buffer.isBuffer(body) ||
        !verifyWebhookSignature(body, req.header('x-razorpay-signature') ?? '', secret)
      ) {
        throw new AppError(400, 'INVALID_SIGNATURE', 'Invalid webhook signature');
      }
      const eventId = z.string().min(1).max(255).parse(req.header('x-razorpay-event-id'));
      let decoded: unknown;
      try {
        decoded = JSON.parse(body.toString('utf8')) as unknown;
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'Malformed JSON body');
      }
      const eventName = z.object({ event: z.string() }).parse(decoded).event;
      if (eventName === 'refund.processed' || eventName === 'refund.failed') {
        const parsed = refundEvent.parse(decoded);
        const refund = parsed.payload.refund.entity;
        await withTransaction(db, (tx) =>
          processRefundEvent(tx, {
            eventId,
            providerRefundId: refund.id,
            providerPaymentId: refund.payment_id,
            amountPaise: refund.amount,
            outcome: parsed.event === 'refund.processed' ? 'processed' : 'failed',
          }),
        );
      } else if (eventName === 'payment.captured' || eventName === 'payment.failed') {
        const parsed = paymentEvent.parse(decoded);
        const payment = parsed.payload.payment.entity;
        await withTransaction(db, (tx) =>
          processPaymentEvent(tx, {
            provider: 'razorpay',
            eventId,
            orderId: payment.order_id,
            paymentId: payment.id,
            amountPaise: payment.amount,
            currency: payment.currency,
            outcome: parsed.event === 'payment.captured' ? 'captured' : 'failed',
          }),
        );
        if (parsed.event === 'payment.captured' && redis.status === 'ready') {
          void db
            .query<{ event_id: string }>(
              `SELECT b.event_id FROM payment_orders o JOIN bookings b ON b.id = o.booking_id WHERE o.provider = 'razorpay' AND o.provider_order_id = $1`,
              [payment.order_id],
            )
            .then(async (events) => {
              if (events.rows[0]) await publishSeatChange(redis, events.rows[0].event_id);
            })
            .catch((err: unknown) => req.log.warn({ err }, 'seat update could not be published'));
        }
      }
      res.status(200).json({ received: true });
    },
  );
  return router;
}
