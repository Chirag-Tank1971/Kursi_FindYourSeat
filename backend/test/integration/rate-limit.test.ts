import { randomInt, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/http/app';
import { createTestDeps, type TestDeps } from '../helpers/deps';
import { signToken } from '../../src/modules/auth/auth.service';

describe('request rate limiting', () => {
  let deps: TestDeps;
  beforeAll(() => {
    deps = createTestDeps({
      ENABLE_RATE_LIMIT: true,
      TRUST_PROXY: true,
      RATE_LIMIT_IP_PER_MINUTE: 2,
    });
  });
  afterAll(() => deps.close());

  it('returns 429 and retry headers after the configured limit', async () => {
    const app = createApp(deps);
    const ip = `198.${randomInt(18, 20)}.${randomInt(0, 256)}.${randomInt(1, 255)}`;
    const call = () => request(app).get('/unknown').set('X-Forwarded-For', ip);
    expect((await call()).status).toBe(404);
    expect((await call()).status).toBe(404);
    const blocked = await call();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.headers['ratelimit-remaining']).toBe('0');
    expect((await request(app).get('/health/live').set('X-Forwarded-For', ip)).status).toBe(200);
  });

  it('fails closed if Redis cannot enforce the limit', async () => {
    const command = jest
      .spyOn(deps.redis, 'eval')
      .mockRejectedValueOnce(new Error('Redis unavailable'));
    try {
      const res = await request(createApp(deps))
        .get('/unknown')
        .set('X-Forwarded-For', '198.51.100.1');
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('RATE_LIMIT_UNAVAILABLE');
    } finally {
      command.mockRestore();
    }
  });

  it('limits booking attempts per authenticated user', async () => {
    const config = {
      ...deps.config,
      RATE_LIMIT_IP_PER_MINUTE: 100,
      RATE_LIMIT_BOOKING_PER_MINUTE: 2,
    };
    const app = createApp({ ...deps, config });
    const token = signToken(config, { id: randomUUID(), name: 'tester' });
    const ip = `198.${randomInt(18, 20)}.${randomInt(0, 256)}.${randomInt(1, 255)}`;
    const call = () =>
      request(app)
        .post('/bookings')
        .set('X-Forwarded-For', ip)
        .set('authorization', `Bearer ${token}`)
        .set('idempotency-key', 'test')
        .send({});
    expect((await call()).status).toBe(400);
    expect((await call()).status).toBe(400);
    expect((await call()).status).toBe(429);
  });
});
