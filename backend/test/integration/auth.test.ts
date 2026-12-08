import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../../src/http/app';
import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';

describe('dev login and authentication', () => {
  let deps: TestDeps;
  let app: ReturnType<typeof createApp>;

  beforeAll(() => {
    deps = createTestDeps();
    app = createApp(deps);
  });
  beforeEach(() => resetDatabase(deps.db));
  afterAll(() => deps.close());

  it('registers and authenticates an account without exposing another user’s bookings', async () => {
    const first = await request(app)
      .post('/auth/signup')
      .send({ name: 'Asha', email: 'ASHA@example.com', password: 'correct horse battery' });
    expect(first.status).toBe(201);
    const login = await request(app)
      .post('/auth/login')
      .send({ email: 'asha@example.com', password: 'correct horse battery' });
    expect(login.status).toBe(200);
    expect(login.body.user.id).toBe(first.body.user.id);
    expect(
      (
        await request(app)
          .post('/auth/login')
          .send({ email: 'asha@example.com', password: 'incorrect password' })
      ).status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/auth/signup')
          .send({ name: 'Asha', email: 'asha@example.com', password: 'correct horse battery' })
      ).status,
    ).toBe(409);
    const bookings = await request(app)
      .get('/bookings')
      .set('authorization', `Bearer ${login.body.token}`);
    expect(bookings.status).toBe(200);
    expect(bookings.body.bookings).toEqual([]);
    expect((await request(app).get('/bookings')).status).toBe(401);
  });

  it('creates the user on first login and returns a bearer token', async () => {
    const res = await request(app).post('/auth/dev-login').send({ name: 'asha' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ tokenType: 'Bearer', user: { name: 'asha' } });
    expect(typeof res.body.token).toBe('string');
  });

  it('dev login does not exist unless ENABLE_DEV_LOGIN is on (it has no password check)', async () => {
    const locked = createApp({ ...deps, config: { ...deps.config, ENABLE_DEV_LOGIN: false } });
    const res = await request(locked).post('/auth/dev-login').send({ name: 'asha' });
    expect(res.status).toBe(404);
  });

  it('logging in again with the same name returns the same user', async () => {
    const first = await request(app).post('/auth/dev-login').send({ name: 'asha' });
    const second = await request(app).post('/auth/dev-login').send({ name: 'asha' });
    expect(second.body.user.id).toBe(first.body.user.id);
  });

  it('creates separate demo identities for visitors with the same display name', async () => {
    const first = await request(app).post('/auth/demo-session').send({ name: 'asha' });
    const second = await request(app).post('/auth/demo-session').send({ name: 'asha' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.user.name).toBe('asha');
    expect(second.body.user.id).not.toBe(first.body.user.id);
  });

  it('does not expose name-only development login in production', async () => {
    const production = createApp({
      ...deps,
      config: { ...deps.config, NODE_ENV: 'production', ENABLE_DEMO_MODE: true },
    });
    expect((await request(production).post('/auth/dev-login').send({ name: 'asha' })).status).toBe(
      404,
    );
  });

  it('accepts a name with single spaces between words', async () => {
    const res = await request(app).post('/auth/dev-login').send({ name: 'Asha Rao' });
    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe('Asha Rao');
  });

  it.each(['a b<script>', ' asha', 'asha ', 'asha  rao', 'a'])(
    'rejects invalid name %p',
    async (name) => {
      const res = await request(app).post('/auth/dev-login').send({ name });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    },
  );

  it('protected routes require a token', async () => {
    const res = await request(app).get('/bookings/00000000-0000-4000-8000-000000000000');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects a token signed with a different secret (forged)', async () => {
    const forged = jwt.sign({ name: 'x' }, 'not-the-real-secret-not-the-real-secret', {
      subject: '00000000-0000-4000-8000-000000000000',
      issuer: 'kursi',
      audience: 'kursi-api',
    });
    const res = await request(app)
      .get('/bookings/00000000-0000-4000-8000-000000000000')
      .set('authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  it('rejects an unsigned token (alg "none" attack)', async () => {
    const unsigned = jwt.sign({ name: 'x', sub: 'u', iss: 'kursi', aud: 'kursi-api' }, '', {
      algorithm: 'none',
    });
    const res = await request(app)
      .get('/bookings/00000000-0000-4000-8000-000000000000')
      .set('authorization', `Bearer ${unsigned}`);
    expect(res.status).toBe(401);
  });

  it('rejects an expired token', async () => {
    const expired = jwt.sign({ name: 'x' }, deps.config.JWT_SECRET, {
      subject: '00000000-0000-4000-8000-000000000000',
      issuer: 'kursi',
      audience: 'kursi-api',
      expiresIn: -10,
    });
    const res = await request(app)
      .get('/bookings/00000000-0000-4000-8000-000000000000')
      .set('authorization', `Bearer ${expired}`);
    expect(res.status).toBe(401);
  });
});
