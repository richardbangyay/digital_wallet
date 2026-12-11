import type { Request } from 'express';
import { badRequest } from '../lib/errors';

/** Money-moving endpoints require an `Idempotency-Key` header (client-generated, e.g. a UUID v4). */
export function requireIdempotencyKey(req: Request): string {
  const key = req.header('Idempotency-Key');
  if (!key || !/^[A-Za-z0-9_\-:.]{8,64}$/.test(key)) {
    throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8-64 chars, e.g. a UUID)');
  }
  return key;
}
