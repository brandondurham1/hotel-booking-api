import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { User, type UserDoc } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';

export interface AuthedRequest extends Request {
  user: UserDoc;
}

export const signToken = (user: { _id: unknown; role: string }) =>
  jwt.sign({ sub: String(user._id), role: user.role }, config.jwtSecret, { expiresIn: '14d' });

/** Verifies the Bearer token and loads the user. Pass a role to restrict access. */
export function requireAuth(role?: 'guest' | 'staff') {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new HttpError(401, 'Please sign in.');
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
    } catch {
      throw new HttpError(401, 'Your session has expired. Please sign in again.');
    }
    const user = await User.findById(payload.sub).lean<UserDoc>();
    if (!user) throw new HttpError(401, 'Account not found.');
    // A password reset signs the account out everywhere (JWT iat is in seconds).
    if (user.passwordChangedAt && (payload.iat ?? 0) < Math.floor(user.passwordChangedAt.getTime() / 1000)) {
      throw new HttpError(401, 'Your password was changed. Please sign in again.');
    }
    if (role && user.role !== role) throw new HttpError(403, 'You do not have access to this area.');
    (req as AuthedRequest).user = user;
    next();
  };
}

/** The signed-in user on a route behind requireAuth(). */
export const currentUser = (req: Request) => (req as AuthedRequest).user;
