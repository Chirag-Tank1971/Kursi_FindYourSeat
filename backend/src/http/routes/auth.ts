import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { devLogin, signToken } from '../../modules/auth/auth.service';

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
  config: Pick<Config, 'JWT_SECRET' | 'JWT_TTL_SECONDS' | 'ENABLE_DEV_LOGIN' | 'NODE_ENV'>;
}): Router {
  const router = Router();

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
