import { createHmac } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/http/app';
import { reconcileOrder } from '../../src/modules/payments/reconcile';
import { processPaymentEvent } from '../../src/modules/payments/process-event';
import { withTransaction } from '../../src/infra/transaction';
import { createTestDeps, resetDatabase } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent } from '../helpers/fixtures';

it('verifies raw Razorpay webhooks before processing and deduplicates retries', async () => {
  const secret = 'test-webhook-secret';
  const deps = createTestDeps({ ENABLE_FAKE_PAYMENTS: true, RAZORPAY_WEBHOOK_SECRET: secret });
  try {
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [user] = await createUsers(deps.db, deps.config, 1);
    const app = createApp(deps);
    const production = createApp({ ...deps, config: { ...deps.config, NODE_ENV: 'production' } });
    expect((await request(production).post('/webhooks/razorpay').send({})).status).toBe(404);
    const held = await request(app)
      .post('/bookings')
      .set('authorization', user!.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: [seatIds[0]] });
    const order = await request(app)
      .post(`/bookings/${held.body.id}/payment`)
      .set('authorization', user!.auth)
      .set('idempotency-key', newKey())
      .send({});
    expect(order.status).toBe(200);
    await deps.db.query(`UPDATE payment_orders SET provider = 'razorpay' WHERE booking_id = $1`, [
      held.body.id,
    ]);
    const payload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_test',
            order_id: order.body.orderId,
            amount: order.body.amountPaise,
            currency: order.body.currency,
          },
        },
      },
    });
    const signature = createHmac('sha256', secret).update(payload).digest('hex');
    const send = (sig: string) =>
      request(app)
        .post('/webhooks/razorpay')
        .set('content-type', 'application/json')
        .set('x-razorpay-event-id', 'evt_test')
        .set('x-razorpay-signature', sig)
        .send(payload);
    expect((await send('0'.repeat(64))).status).toBe(400);
    expect((await send(signature)).status).toBe(200);
    expect((await send(signature)).status).toBe(200);
    const result = await deps.db.query(`SELECT status FROM bookings WHERE id = $1`, [held.body.id]);
    expect(result.rows[0].status).toBe('CONFIRMED');
    expect((await deps.db.query(`SELECT id FROM payments`)).rows).toHaveLength(1);
    await withTransaction(deps.db, (tx) =>
      processPaymentEvent(tx, {
        provider: 'razorpay',
        eventId: 'evt_second',
        paymentId: 'pay_second',
        orderId: order.body.orderId as string,
        amountPaise: order.body.amountPaise as number,
        currency: order.body.currency as string,
        outcome: 'captured',
      }),
    );
    await deps.db.query(`UPDATE refunds SET provider_refund_id = 'refund_test'`);
    const refundBody = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'refund_test',
            payment_id: 'pay_second',
            amount: order.body.amountPaise,
          },
        },
      },
    });
    const refundSignature = createHmac('sha256', secret).update(refundBody).digest('hex');
    const refundResponse = await request(app)
      .post('/webhooks/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-event-id', 'evt_refund')
      .set('x-razorpay-signature', refundSignature)
      .send(refundBody);
    expect(refundResponse.status).toBe(200);
    expect((await deps.db.query(`SELECT status FROM refunds`)).rows[0].status).toBe('PROCESSED');
  } finally {
    await deps.close();
  }
});

it('reconciles a captured payment when its webhook was lost', async () => {
  const deps = createTestDeps({ ENABLE_FAKE_PAYMENTS: true });
  try {
    await resetDatabase(deps.db);
    const { eventId, seatIds } = await seedDemoEvent(deps.db);
    const [user] = await createUsers(deps.db, deps.config, 1);
    const app = createApp(deps);
    const held = await request(app)
      .post('/bookings')
      .set('authorization', user!.auth)
      .set('idempotency-key', newKey())
      .send({ eventId, seatIds: [seatIds[0]] });
    const order = await request(app)
      .post(`/bookings/${held.body.id}/payment`)
      .set('authorization', user!.auth)
      .set('idempotency-key', newKey())
      .send({});
    expect(order.status).toBe(200);
    await deps.db.query(`UPDATE payment_orders SET provider = 'razorpay' WHERE booking_id = $1`, [
      held.body.id,
    ]);
    const provider = {
      listOrderPayments: () =>
        Promise.resolve([
          {
            id: 'pay_reconciled',
            order_id: order.body.orderId as string,
            amount: order.body.amountPaise as number,
            currency: order.body.currency as string,
            status: 'captured',
          },
        ]),
    };
    await reconcileOrder(deps.db, provider, order.body.orderId as string);
    await reconcileOrder(deps.db, provider, order.body.orderId as string);
    expect(
      (await deps.db.query(`SELECT status FROM bookings WHERE id = $1`, [held.body.id])).rows[0]
        .status,
    ).toBe('CONFIRMED');
    expect((await deps.db.query(`SELECT id FROM payments`)).rows).toHaveLength(1);
  } finally {
    await deps.close();
  }
});
