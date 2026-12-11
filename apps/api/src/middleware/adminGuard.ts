import type { NextFunction, Request, Response } from 'express';
import type { AdminAuthService, AdminRole } from '../services/adminAuthService';
import { AppError } from '../lib/errors';

/** Authenticates an admin token (idle-expiring Redis session + live role lookup). */
export function requireAdmin(auth: AdminAuthService) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const h = req.headers.authorization;
    if (!h?.startsWith('Bearer ')) return res.status(401).json({ error: 'UNAUTHORIZED' });
    try {
      const claims = await auth.authenticate(h.slice(7));
      req.admin = { id: claims.sub, sessionId: claims.sid, role: claims.role };
      next();
    } catch (err) {
      if (err instanceof AppError) return res.status(err.status).json({ error: err.code });
      next(err);
    }
  };
}

/**
 * RBAC (spec §5):
 *  AUDITOR        read-only
 *  COMPLIANCE_OPS read + freeze/unfreeze accounts, review KYC, resolve flags
 *  SUPER_ADMIN    everything, incl. managing admins
 */
export function requireRole(...roles: AdminRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.admin) return res.status(401).json({ error: 'UNAUTHORIZED' });
    if (req.admin.role !== 'SUPER_ADMIN' && !roles.includes(req.admin.role)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: `Requires role: ${roles.join(' or ')}` });
    }
    next();
  };
}
