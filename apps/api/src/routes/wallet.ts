import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../container';
import { MAX_SINGLE_TX_CENTS } from '../lib/money';
import { requireIdempotencyKey } from '../middleware/idempotency';
import { FEES, LIMITS } from '../services/limits';
import { userContext } from './util';

const amountCents = z.number().int().positive().max(MAX_SINGLE_TX_CENTS);

export function walletRoutes(c: Container) {
  const r = Router();

  /** Dashboard: balance ($0.00 in view-only mode), tier, KYC status. */
  r.get('/', async (req, res) => {
    res.json(await c.wallet.summary(req.user!.id));
  });

  r.get('/fees-limits', (_req, res) => {
    res.json({ fees: FEES, limits: LIMITS, currency: 'USD' });
  });

  r.get('/transactions', async (req, res) => {
    const q = z
      .object({ limit: z.coerce.number().int().min(1).max(100).default(25), before: z.string().datetime().optional() })
      .parse(req.query);
    res.json(await c.wallet.history(req.user!.id, q));
  });

  /**
   * "Add Cash": returns an IDV link token until KYC passes, then a bank-link token (spec §3B).
   * `mock: true` (PLAID_MODE=mock, never allowed in production) tells the app the token is not a real Plaid
   * token, so it must not open Plaid Link with it; the app runs a local stand-in for the Plaid screens instead.
   */
  r.post('/cash-in/link-token', async (req, res) => {
    res.json({ ...(await c.kyc.createCashInLinkToken(req.user!.id)), mock: c.config.PLAID_MODE === 'mock' });
  });

  /** Called by the app when Plaid IDV Link finishes, in case the webhook hasn't arrived yet. */
  r.post('/kyc/sync', async (req, res) => {
    res.json(await c.kyc.syncLatest(req.user!.id));
  });

  /** Exchange Link's public_token for an access token (stored envelope-encrypted). */
  r.post('/plaid/exchange-token', async (req, res) => {
    const body = z
      .object({ publicToken: z.string().min(8), accountId: z.string().min(1).max(128), institutionName: z.string().max(120).nullish() })
      .parse(req.body);
    res.status(201).json(await c.wallet.linkBankAccount(userContext(req), body));
  });

  r.get('/bank-accounts', async (req, res) => {
    res.json(await c.wallet.listBankAccounts(req.user!.id));
  });

  r.post('/cash-in', async (req, res) => {
    const idempotencyKey = requireIdempotencyKey(req);
    const body = z.object({ plaidItemId: z.string().uuid(), amountCents }).parse(req.body);
    res.status(202).json(await c.wallet.cashIn(userContext(req), { ...body, idempotencyKey }));
  });

  r.post('/cash-out', async (req, res) => {
    const idempotencyKey = requireIdempotencyKey(req);
    const body = z.object({ plaidItemId: z.string().uuid(), amountCents }).parse(req.body);
    res.status(202).json(await c.wallet.cashOut(userContext(req), { ...body, idempotencyKey }));
  });

  /** Venmo-style P2P: recipient is "@handle" or an E.164 phone number. */
  r.post('/p2p', async (req, res) => {
    const idempotencyKey = requireIdempotencyKey(req);
    const body = z
      .object({ recipient: z.string().trim().min(2).max(40), amountCents, note: z.string().trim().max(280).nullish() })
      .parse(req.body);
    res.status(201).json(await c.wallet.sendP2P(userContext(req), { ...body, idempotencyKey }));
  });

  return r;
}
