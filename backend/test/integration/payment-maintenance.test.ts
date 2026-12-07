import request from 'supertest';
import { createApp } from '../../src/http/app';
import { runPaymentMaintenance } from '../../src/jobs/payment-maintenance';
import { createTestDeps, resetDatabase } from '../helpers/deps';
import { createUsers, newKey, seedDemoEvent } from '../helpers/fixtures';

it('recovers an order intent and reconciles a lost captured webhook', async () => {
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
    await deps.db.query(
      `UPDATE payment_orders SET provider = 'razorpay', provider_order_id = NULL, status = 'CREATING', updated_at = now() - interval '3 minutes'`,
    );
    const recovered = {
      id: 'order_recovered',
      receipt: held.body.id as string,
      amount: held.body.amountPaise as number,
      currency: held.body.currency as string,
    };
    const provider = {
      findOrder: () => Promise.resolve(recovered),
      listOrderPayments: () =>
        Promise.resolve([
          {
            id: 'pay_recovered',
            order_id: recovered.id,
            amount: recovered.amount,
            currency: recovered.currency,
            status: 'captured',
          },
        ]),
      refund: () => Promise.reject(new Error('unexpected refund')),
    };
    await runPaymentMaintenance(deps.db, provider, deps.logger);
    expect(
      (await deps.db.query(`SELECT status FROM bookings WHERE id = $1`, [held.body.id])).rows[0]
        .status,
    ).toBe('CONFIRMED');
    expect(
      (await deps.db.query(`SELECT status, provider_order_id FROM payment_orders`)).rows[0],
    ).toEqual({ status: 'PAID', provider_order_id: recovered.id });
  } finally {
    await deps.close();
  }
});
