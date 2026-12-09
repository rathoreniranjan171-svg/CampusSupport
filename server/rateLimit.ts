import type { NextFunction, Request, Response } from 'express';
import { SERVER_CONFIG } from './config.ts';
import { ApiError } from './errors.ts';

const userTimestamps = new Map<string, number[]>();

export function enforceUserRateLimit(req: Request, _res: Response, next: NextFunction): void {
  const uid = req.auth?.uid;
  if (!uid) {
    next(new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.'));
    return;
  }

  const now = Date.now();
  const windowStart = now - SERVER_CONFIG.rateLimitWindowMs;
  const existing = (userTimestamps.get(uid) ?? []).filter((ts) => ts > windowStart);

  if (existing.length >= SERVER_CONFIG.rateLimitMax) {
    userTimestamps.set(uid, existing);
    next(
      new ApiError(
        429,
        'RATE_LIMITED',
        'You have sent several requests quickly. Please wait a few minutes before sending another message.'
      )
    );
    return;
  }

  existing.push(now);
  userTimestamps.set(uid, existing);
  next();
}
