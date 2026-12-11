import type { Request } from 'express';
import { normalizeIp } from '../services/auditService';
import type { RequestContext } from '../services/walletService';

export function clientInfo(req: Request) {
  return { ip: normalizeIp(req.ip), userAgent: req.header('user-agent') ?? null };
}

export function userContext(req: Request): RequestContext {
  return { userId: req.user!.id, deviceIdentifier: req.user!.deviceId, ...clientInfo(req) };
}
