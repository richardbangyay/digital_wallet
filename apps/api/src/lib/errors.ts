import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { Logger } from 'pino';

/** An error that is safe to show to API clients. `code` is a stable machine-readable string. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
  }
}

export const badRequest = (code: string, message?: string, details?: unknown) => new AppError(400, code, message, details);
export const unauthorized = (code = 'UNAUTHORIZED', message?: string) => new AppError(401, code, message);
export const forbidden = (code = 'FORBIDDEN', message?: string) => new AppError(403, code, message);
export const notFound = (code = 'NOT_FOUND', message?: string) => new AppError(404, code, message);
export const conflict = (code: string, message?: string) => new AppError(409, code, message);
export const unprocessable = (code: string, message?: string, details?: unknown) => new AppError(422, code, message, details);
export const tooManyRequests = (code = 'RATE_LIMITED', message?: string) => new AppError(429, code, message);

export function errorHandler(logger: Logger) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: err.code, message: err.message, details: err.details });
    }
    if (err instanceof ZodError) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', details: err.flatten() });
    }
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') return res.status(400).json({ error: 'INVALID_JSON' });
    logger.error({ err, path: req.path }, 'unhandled error');
    return res.status(500).json({ error: 'INTERNAL_ERROR' });
  };
}
