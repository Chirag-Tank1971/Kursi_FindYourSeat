import type { Request, RequestHandler } from 'express';
import { type AuthUser, verifyToken } from '../../modules/auth/auth.service';
import { AppError } from '../errors';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/** Requires `Authorization: Bearer <token>` and puts the user on req.user. */
export function requireAuth(config: Parameters<typeof verifyToken>[0]): RequestHandler {
  return (req, _res, next) => {
    const header = req.headers.authorization;
    const match = header?.match(/^Bearer (\S+)$/);
    if (!match?.[1]) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Missing Authorization: Bearer <token> header');
    }
    req.user = verifyToken(config, match[1]);
    next();
  };
}

/** For handlers behind requireAuth: the user is always there. */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new AppError(401, 'UNAUTHENTICATED', 'Not logged in');
  return req.user;
}
