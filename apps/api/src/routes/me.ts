import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../container';
import { isUniqueViolation } from '../lib/db';
import { conflict, notFound } from '../lib/errors';
import { publicUser } from '../services/authService';
import { writeAudit } from '../services/auditService';
import { clientInfo } from './util';

export function meRoutes(c: Container) {
  const r = Router();

  r.get('/', async (req, res) => {
    const { rows } = await c.db.query(`SELECT * FROM users WHERE id = $1`, [req.user!.id]);
    if (!rows[0]) throw notFound('USER_NOT_FOUND');
    res.json(publicUser(rows[0]));
  });

  /** Profile details users can set themselves in view-only mode (legal name comes from KYC). */
  r.patch('/', async (req, res) => {
    const body = z
      .object({
        handle: z
          .string()
          .trim()
          .regex(/^@?[A-Za-z0-9_]{3,30}$/, 'Handles are 3-30 letters, digits or underscores')
          .transform((h) => h.replace(/^@/, ''))
          .optional(),
        email: z.string().trim().toLowerCase().email().max(255).optional(),
      })
      .strict()
      .parse(req.body);
    try {
      const { rows } = await c.db.query(
        `UPDATE users SET handle = COALESCE($2, handle), email = COALESCE($3, email) WHERE id = $1 RETURNING *`,
        [req.user!.id, body.handle ?? null, body.email ?? null],
      );
      await writeAudit(c.db, { actorType: 'USER', actorId: req.user!.id, action: 'PROFILE_UPDATED', entityType: 'USER', entityId: req.user!.id, ...clientInfo(req), metadata: { fields: Object.keys(body) } });
      res.json(publicUser(rows[0]));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('HANDLE_OR_EMAIL_TAKEN', 'That handle or email is already in use');
      throw err;
    }
  });

  r.get('/devices', async (req, res) => {
    const { rows } = await c.db.query(
      `SELECT id, device_identifier, platform, is_active, last_authenticated_at, created_at FROM user_devices WHERE user_id = $1 ORDER BY created_at DESC`,
      [req.user!.id],
    );
    res.json(rows);
  });

  return r;
}
