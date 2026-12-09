import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function attachRequestId(req: Request, res: Response, next: NextFunction): void {
  const incomingId = req.header('x-request-id');
  const requestId =
    incomingId && /^[a-zA-Z0-9_\-]{6,128}$/.test(incomingId)
      ? incomingId
      : `req_${crypto.randomUUID()}`;
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function getRequestId(res: Response): string {
  return typeof res.locals.requestId === 'string' ? res.locals.requestId : `req_${crypto.randomUUID()}`;
}

export function apiErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const requestId = getRequestId(res);

  if (err instanceof ApiError) {
    console.warn(`[API] request_id=${requestId} ${req.method} ${req.path} -> ${err.statusCode} ${err.code}`);
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        request_id: requestId,
      },
    });
    return;
  }

  // Never log full request bodies, tokens, or stack traces to clients (VAL-05, Sec 5)
  console.error(
    `[API_ERR] request_id=${requestId} ${req.method} ${req.path} -> 500`,
    err instanceof Error ? err.message : 'Unknown error'
  );

  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong on our side. Please try again.',
      request_id: requestId,
    },
  });
}
