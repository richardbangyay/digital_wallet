import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Container } from '../container';
import { requireAdmin, requireRole } from '../middleware/adminGuard';
import type { AdminActor } from '../services/adminService';
import { clientInfo } from './util';

const dateRange = {
  from: z.coerce.date().default(() => new Date(Date.now() - 30 * 24 * 3600 * 1000)),
  to: z.coerce.date().default(() => new Date()),
};
const txType = z.enum(['CASH_IN', 'P2P_TRANSFER', 'CASH_OUT', 'MERCHANT_QR', 'REVERSAL']);
const reason = z.object({ reason: z.string().trim().min(3).max(500) });

function actor(req: Request): AdminActor {
  return { adminId: req.admin!.id, role: req.admin!.role, ...clientInfo(req) };
}

export function adminRoutes(c: Container) {
  const r = Router();

  r.post('/auth/login', async (req, res) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(1), totpCode: z.string().transform((s) => s.replace(/\s/g, '')).pipe(z.string().regex(/^\d{6}$/)) }).parse(req.body);
    res.json(await c.adminAuth.login(body, clientInfo(req)));
  });

  r.use(requireAdmin(c.adminAuth));

  r.post('/auth/logout', async (req, res) => {
    await c.adminAuth.logout(req.admin!.sessionId);
    res.status(204).end();
  });
  r.get('/me', (req, res) => res.json(req.admin));

  // ---- read-only (all roles)
  r.get('/overview', async (_req, res) => res.json(await c.admin.overview()));
  r.get('/reconciliation', async (_req, res) => res.json(await c.admin.reconciliation()));

  r.get('/transactions', async (req, res) => {
    const q = z
      .object({
        ...dateRange,
        page: z.coerce.number().int().min(0).default(0),
        txType: txType.optional(),
        status: z.enum(['PENDING', 'POSTED', 'FAILED', 'REVERSED']).optional(),
        userId: z.string().uuid().optional(),
        q: z.string().trim().max(128).optional(),
      })
      .parse(req.query);
    res.json(await c.admin.searchTransactions(actor(req), q));
  });
  r.get('/transactions/:id', async (req, res) => {
    res.json(await c.admin.transactionTrace(actor(req), z.string().uuid().parse(req.params.id)));
  });

  r.get('/users', async (req, res) => {
    const { q } = z.object({ q: z.string().max(128).default('') }).parse(req.query);
    res.json(await c.admin.searchUsers(actor(req), q));
  });
  r.get('/users/:id', async (req, res) => {
    res.json(await c.admin.userDetail(actor(req), z.string().uuid().parse(req.params.id)));
  });

  r.get('/flags', async (req, res) => {
    const { status } = z.object({ status: z.enum(['OPEN', 'CLEARED', 'ESCALATED']).optional() }).parse(req.query);
    res.json(await c.admin.listFlags(status));
  });

  r.get('/audit-logs', async (req, res) => {
    const q = z
      .object({
        entityType: z.string().max(50).optional(),
        entityId: z.string().max(128).optional(),
        actorId: z.string().uuid().optional(),
        action: z.string().max(80).optional(),
        page: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);
    res.json(await c.admin.auditLogs(actor(req), q));
  });

  r.get('/exports/transactions', async (req, res) => {
    const q = z
      .object({
        ...dateRange,
        format: z.enum(['csv', 'json']).default('csv'),
        txType: txType.optional(),
        tier: z.enum(['TIER_0_UNVERIFIED', 'TIER_1_VERIFIED', 'SUSPENDED']).optional(),
        minAmountCents: z.coerce.number().int().positive().optional(),
      })
      .parse(req.query);
    const out = await c.admin.exportTransactions(actor(req), q);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    res
      .status(200)
      .set('Content-Type', out.contentType)
      .set('Content-Disposition', `attachment; filename="transactions-${stamp}.${q.format}"`)
      .set('X-Export-Signature', `hmac-sha256=${out.signature}`)
      .set('X-Export-Row-Count', String(out.rowCount))
      .send(out.body);
  });

  // ---- compliance operations
  r.post('/users/:id/freeze', requireRole('COMPLIANCE_OPS'), async (req, res) => {
    const { reason: why } = reason.parse(req.body);
    res.json(await c.admin.freezeUser(actor(req), z.string().uuid().parse(req.params.id), why));
  });
  r.post('/users/:id/unfreeze', requireRole('COMPLIANCE_OPS'), async (req, res) => {
    const { reason: why } = reason.parse(req.body);
    res.json(await c.admin.unfreezeUser(actor(req), z.string().uuid().parse(req.params.id), why));
  });
  r.post('/users/:id/kyc-review', requireRole('COMPLIANCE_OPS'), async (req, res) => {
    const body = reason.extend({ decision: z.enum(['APPROVED', 'REJECTED']) }).parse(req.body);
    res.json(await c.admin.reviewKyc(actor(req), z.string().uuid().parse(req.params.id), body.decision, body.reason));
  });
  r.post('/flags/:id/resolve', requireRole('COMPLIANCE_OPS'), async (req, res) => {
    const body = z.object({ status: z.enum(['CLEARED', 'ESCALATED']), note: z.string().trim().min(3).max(500) }).parse(req.body);
    res.json(await c.admin.resolveFlag(actor(req), z.string().uuid().parse(req.params.id), body.status, body.note));
  });

  // ---- super admin
  r.post('/admins', requireRole('SUPER_ADMIN'), async (req, res) => {
    const body = z
      .object({ email: z.string().email(), password: z.string().min(12), role: z.enum(['AUDITOR', 'COMPLIANCE_OPS', 'SUPER_ADMIN']) })
      .parse(req.body);
    const created = await c.adminAuth.createAdmin(body);
    await c.db.query(
      `INSERT INTO audit_logs (actor_id, actor_type, action, entity_type, entity_id, metadata) VALUES ($1, 'ADMIN', 'ADMIN_CREATED', 'ADMIN_USER', $2, $3)`,
      [req.admin!.id, created.admin.id, JSON.stringify({ role: body.role })],
    );
    res.status(201).json(created);
  });

  return r;
}
