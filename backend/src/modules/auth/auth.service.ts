import jwt from 'jsonwebtoken';
import type { Pool } from 'pg';
import { AppError } from '../../http/errors';

export interface AuthUser {
  id: string;
  name: string;
}

interface TokenConfig {
  JWT_SECRET: string;
  JWT_TTL_SECONDS: number;
}

const ISSUER = 'kursi';
const AUDIENCE = 'kursi-api';

/**
 * DEV LOGIN: "log in" with just a name; the user is created on first use.
 * A deliberate stand-in for a real identity provider (DECISIONS.md D11):
 * everything downstream only needs a verified user id, which this provides.
 */
export async function devLogin(db: Pool, name: string): Promise<AuthUser> {
  const { rows } = await db.query<AuthUser>(
    `INSERT INTO users (name) VALUES ($1)
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id, name`,
    [name],
  );
  return rows[0]!;
}

export function signToken(config: TokenConfig, user: AuthUser): string {
  return jwt.sign({ name: user.name }, config.JWT_SECRET, {
    algorithm: 'HS256',
    subject: user.id,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: config.JWT_TTL_SECONDS,
  });
}

/**
 * Verifies signature, expiry, issuer and audience.
 * `algorithms` is pinned: otherwise a forged token could declare a different
 * algorithm (e.g. "none") and skip the signature check.
 */
export function verifyToken(config: TokenConfig, token: string): AuthUser {
  try {
    const payload = jwt.verify(token, config.JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    if (typeof payload === 'string' || !payload.sub || typeof payload.name !== 'string') {
      throw new Error('unexpected token payload');
    }
    return { id: payload.sub, name: payload.name };
  } catch {
    throw new AppError(401, 'UNAUTHENTICATED', 'Invalid or expired token');
  }
}
