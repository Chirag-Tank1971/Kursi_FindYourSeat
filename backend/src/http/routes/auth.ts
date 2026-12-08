import { Router } from 'express';
import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { devLogin, signToken } from '../../modules/auth/auth.service';
import { AppError } from '../errors';

const scrypt = promisify(scryptCallback);
const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(12).max(128),
});
const signup = credentials.extend({
  name: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[A-Za-z0-9_.-]+( [A-Za-z0-9_.-]+)*$/),
});

const loginBody = z.strictObject({
  // Words of letters, digits, "_", "." or "-", separated by single spaces
  // ("Asha Rao"). No leading/trailing or double spaces, so "Asha" and
  // "Asha " can never become two different users.
  name: z
    .string()
    .min(2)
    .max(40)
    .regex(
      /^[A-Za-z0-9_.-]+( [A-Za-z0-9_.-]+)*$/,
      '2-40 characters: letters, digits, single spaces, "_", "." or "-"',
    ),
});

export function authRouter(deps: {
  db: Pool;
  config: Pick<
    Config,
    'JWT_SECRET' | 'JWT_TTL_SECONDS' | 'ENABLE_DEV_LOGIN' | 'ENABLE_DEMO_MODE' | 'NODE_ENV'
  >;
}): Router {
  const router = Router();

  router.post('/auth/signup', async (req, res) => {
    const body = signup.parse(req.body);
    const salt = randomBytes(16).toString('hex');
    const hash = (await scrypt(body.password, salt, 64)) as Buffer;
    const client = await deps.db.connect();
    try {
      await client.query('BEGIN');
      const identity = `account_${randomUUID().replaceAll('-', '')}`;
      const user = (
        await client.query<{ id: string }>('INSERT INTO users (name) VALUES ($1) RETURNING id', [
          identity,
        ])
      ).rows[0]!;
      await client.query(
        'INSERT INTO accounts (user_id, email, password_hash, display_name) VALUES ($1, $2, $3, $4)',
        [user.id, body.email, `${salt}:${hash.toString('hex')}`, body.name],
      );
      await client.query('COMMIT');
      const profile = { id: user.id, name: body.name };
      res.status(201).json({ token: signToken(deps.config, profile), user: profile });
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === '23505')
        throw new AppError(409, 'ACCOUNT_EXISTS', 'An account with this email already exists');
      throw error;
    } finally {
      client.release();
    }
  });

  router.post('/auth/login', async (req, res) => {
    const body = credentials.parse(req.body);
    const result = await deps.db.query<{
      user_id: string;
      display_name: string;
      password_hash: string;
    }>('SELECT user_id, display_name, password_hash FROM accounts WHERE email = $1', [body.email]);
    const account = result.rows[0];
    const [salt, stored] = account?.password_hash.split(':') ?? [
      '00000000000000000000000000000000',
      '00'.repeat(64),
    ];
    const hash = (await scrypt(body.password, salt!, 64)) as Buffer;
    if (!account || !timingSafeEqual(hash, Buffer.from(stored!, 'hex')))
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password');
    const user = { id: account.user_id, name: account.display_name };
    res.json({ token: signToken(deps.config, user), user });
  });

  if (deps.config.ENABLE_DEV_LOGIN || deps.config.ENABLE_DEMO_MODE)
    router.post('/auth/demo-session', async (req, res) => {
      const { name } = loginBody.parse(req.body);
      // The database identifier is unguessable and independent of the display
      // name; two visitors choosing the same name get different accounts.
      const identity = await devLogin(deps.db, `demo_${randomUUID().replaceAll('-', '')}`);
      const user = { id: identity.id, name };
      res.json({
        token: signToken(deps.config, user),
        tokenType: 'Bearer',
        expiresIn: deps.config.JWT_TTL_SECONDS,
        user,
      });
    });

  if (deps.config.ENABLE_DEV_LOGIN && deps.config.NODE_ENV !== 'production')
    router.post('/auth/dev-login', async (req, res) => {
      const { name } = loginBody.parse(req.body);
      const user = await devLogin(deps.db, name);
      res.json({
        token: signToken(deps.config, user),
        tokenType: 'Bearer',
        expiresIn: deps.config.JWT_TTL_SECONDS,
        user,
      });
    });

  return router;
}
