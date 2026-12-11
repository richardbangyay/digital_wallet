import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../container';
import { MockPlaidGateway } from '../services/plaidGateway';
import { ConsoleSmsSender } from '../services/smsSender';
import { notFound } from '../lib/errors';

/**
 * Local-development helpers, mounted ONLY when PLAID_MODE=mock and NODE_ENV != production.
 * They let you drive the Plaid/ACH lifecycle without Plaid credentials.
 */
export function devRoutes(c: Container) {
  const r = Router();
  const plaid = c.plaid as MockPlaidGateway;

  /**
   * The local test admin's sign-in details, for the admin login page's "Fill in test admin" button.
   * 404 unless DEV_ADMIN_EMAIL, DEV_ADMIN_PASSWORD and ADMIN_DEV_FIXED_TOTP are all set (config.ts refuses them in production).
   */
  r.get('/admin-login', (_req, res) => {
    const { DEV_ADMIN_EMAIL: email, DEV_ADMIN_PASSWORD: password, ADMIN_DEV_FIXED_TOTP: code } = c.config;
    if (!email || !password || !code) throw notFound();
    res.json({ email: email.toLowerCase(), password, code });
  });

  /** Read the last SMS (OTP) sent to a phone. */
  r.get('/sms/:phone', (req, res) => {
    if (!(c.sms instanceof ConsoleSmsSender)) throw notFound();
    const last = [...c.sms.outbox].reverse().find((m) => m.to === req.params.phone);
    res.json(last ?? null);
  });

  /** Simulate an ACH lifecycle event for a transfer, then process it like the TRANSFER_EVENTS_UPDATE webhook would. */
  r.post('/plaid/transfer-event', async (req, res) => {
    const body = z
      .object({ transferId: z.string(), eventType: z.enum(['posted', 'settled', 'funds_available', 'failed', 'cancelled', 'returned']), failureReason: z.string().optional() })
      .parse(req.body);
    plaid.emitTransferEvent(body.transferId, body.eventType, body.failureReason ?? null);
    res.json({ applied: await c.wallet.processTransferEvents() });
  });

  /** Simulate Plaid IDV finishing with a given outcome, then deliver the STATUS_UPDATED webhook internally. */
  r.post('/plaid/idv', async (req, res) => {
    const body = z.object({ userId: z.string().uuid(), status: z.enum(['success', 'failed', 'pending_review']) }).parse(req.body);
    const idvId = plaid.completeIdv(body.userId, body.status);
    res.json({ idvId, kycStatus: await c.kyc.handleIdvStatusUpdated(idvId) });
  });

  return r;
}
