import { Redis } from 'ioredis';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../../src/http/app';
import { createTestDeps, type TestDeps } from '../helpers/deps';

describe('health endpoints', () => {
  let deps: TestDeps;

  beforeAll(() => {
    deps = createTestDeps();
  });
  afterAll(() => deps.close());

  it('GET /health/live returns 200 without touching dependencies', async () => {
    const res = await request(createApp(deps)).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /health/ready returns 200 when Postgres and Redis are reachable', async () => {
    const res = await request(createApp(deps)).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.checks.postgres.ok).toBe(true);
    expect(res.body.checks.redis.ok).toBe(true);
  });

  it('GET /health/ready returns 503 when Postgres is down, so the load balancer drains this instance', async () => {
    // Nothing listens on port 1: the connection fails immediately.
    const deadDb = new Pool({
      connectionString: 'postgres://x:x@127.0.0.1:1/x',
      connectionTimeoutMillis: 500,
    });
    try {
      const res = await request(createApp({ ...deps, db: deadDb })).get('/health/ready');
      expect(res.status).toBe(503);
      expect(res.body.status).toBe('unavailable');
      expect(res.body.checks.postgres.ok).toBe(false);
      expect(res.body.checks.redis.ok).toBe(true);
    } finally {
      await deadDb.end();
    }
  });

  it('GET /health/ready returns 503 when Redis is down', async () => {
    const deadRedis = new Redis('redis://127.0.0.1:1', {
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      lazyConnect: true,
    });
    deadRedis.on('error', () => undefined);
    // Let the connection attempt fail for real (nothing listens on port 1), so
    // the client is in the same "closed" state as after a Redis crash.
    await deadRedis.connect().catch(() => undefined);
    expect(deadRedis.status).toBe('end');

    const res = await request(createApp({ ...deps, redis: deadRedis })).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.redis).toMatchObject({ ok: false, error: 'unreachable' });
    // The raw driver error (which may contain host/port details) must not leak.
    expect(JSON.stringify(res.body)).not.toContain('127.0.0.1');
  });

  it('echoes a valid incoming x-request-id so logs can be correlated across services', async () => {
    const res = await request(createApp(deps)).get('/health/live').set('x-request-id', 'abc-123');
    expect(res.headers['x-request-id']).toBe('abc-123');
  });

  it('returns the standard error shape for unknown routes', async () => {
    const res = await request(createApp(deps)).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.requestId).toBeDefined();
  });

  it('returns 400 INVALID_JSON for a malformed body', async () => {
    const res = await request(createApp(deps))
      .post('/anything')
      .set('content-type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });
});
