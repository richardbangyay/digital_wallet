import express, { Router } from 'express';
import type { Container } from '../container';
import { writeAudit } from '../services/auditService';

/**
 * Plaid webhooks. The raw body is kept so the Plaid-Verification JWT's request_body_sha256 can be checked
 * byte-for-byte before anything in the payload is trusted (spec §6).
 */
export function webhookRoutes(c: Container) {
  const r = Router();

  r.post('/plaid', express.raw({ type: '*/*', limit: '256kb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    if (c.config.PLAID_WEBHOOK_VERIFICATION === 'on') {
      await c.webhookVerifier.verify(req.header('plaid-verification'), raw);
    }
    const body = JSON.parse(raw.toString('utf8') || '{}');
    const { webhook_type: type, webhook_code: code } = body;

    if (type === 'IDENTITY_VERIFICATION' && code === 'STATUS_UPDATED') {
      await c.kyc.handleIdvStatusUpdated(body.identity_verification_id);
    } else if (type === 'TRANSFER' && code === 'TRANSFER_EVENTS_UPDATE') {
      await c.wallet.processTransferEvents();
    } else {
      await writeAudit(c.db, {
        actorType: 'WEBHOOK',
        action: 'PLAID_WEBHOOK_IGNORED',
        entityType: 'WEBHOOK',
        entityId: `${type ?? 'unknown'}:${code ?? 'unknown'}`,
        metadata: { itemId: body.item_id ?? null },
      });
    }
    res.json({ received: true });
  });

  return r;
}
