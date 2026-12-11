import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auth, passKyc, plaidWebhookJwt, sendPlaidWebhook, setupTestEnv, signUp, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await setupTestEnv();
});
afterAll(async () => {
  await env.c.close();
});

describe('onboarding step 5: Add Cash KYC gate', () => {
  it('blocks money movement before KYC', async () => {
    const user = await signUp(env);
    const res = await request(env.app)
      .post('/wallet/p2p')
      .set(auth(user))
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ recipient: '@nobody', amountCents: 100 });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('KYC_REQUIRED');
  });

  it('Step A: issues an identity_verification link token and marks KYC PENDING', async () => {
    const user = await signUp(env);
    const res = await request(env.app).post('/wallet/cash-in/link-token').set(auth(user)).expect(200);
    expect(res.body.flow).toBe('KYC_REQUIRED');
    expect(res.body.link_token).toContain('idv');
    expect(res.body.mock).toBe(true); // tests run with PLAID_MODE=mock: the app must not open real Plaid Link
    const { rows } = await env.c.db.query(`SELECT kyc_status FROM users WHERE id = $1`, [user.id]);
    expect(rows[0].kyc_status).toBe('PENDING');
  });

  it('Step B: STATUS_UPDATED webhook upgrades to TIER_1, sets legal name, provisions the wallet, writes audit', async () => {
    const user = await signUp(env);
    await passKyc(env, user);
    const { rows } = await env.c.db.query(`SELECT kyc_status, tier, full_name, plaid_idv_session_id FROM users WHERE id = $1`, [user.id]);
    expect(rows[0]).toMatchObject({ kyc_status: 'APPROVED', tier: 'TIER_1_VERIFIED', full_name: 'Alex Rivera' });
    expect(rows[0].plaid_idv_session_id).toMatch(/^idv_/);
    const wallet = await env.c.db.query(`SELECT cached_balance_cents FROM ledger_accounts WHERE user_id = $1 AND account_type = 'USER_WALLET'`, [user.id]);
    expect(wallet.rows[0].cached_balance_cents).toBe('0');
    const audit = await env.c.db.query(`SELECT action, actor_type FROM audit_logs WHERE entity_id = $1 AND action = 'PLAID_KYC_APPROVED'`, [user.id]);
    expect(audit.rows[0]).toMatchObject({ actor_type: 'WEBHOOK' });

    // Step C: now Add Cash returns a bank-link (auth + transfer) token.
    const link = await request(env.app).post('/wallet/cash-in/link-token').set(auth(user)).expect(200);
    expect(link.body.flow).toBe('FUND_WALLET');

    // Replayed / stale webhook can't downgrade an approved user.
    await passKyc(env, user, 'failed');
    const after = await env.c.db.query(`SELECT kyc_status FROM users WHERE id = $1`, [user.id]);
    expect(after.rows[0].kyc_status).toBe('APPROVED');
  });

  it('failed IDV -> REJECTED, stays TIER_0, no wallet', async () => {
    const user = await signUp(env);
    await passKyc(env, user, 'failed');
    const { rows } = await env.c.db.query(`SELECT kyc_status, tier FROM users WHERE id = $1`, [user.id]);
    expect(rows[0]).toMatchObject({ kyc_status: 'REJECTED', tier: 'TIER_0_UNVERIFIED' });
    const res = await request(env.app).post('/wallet/cash-in/link-token').set(auth(user));
    expect(res.body.error).toBe('KYC_REJECTED');
  });

  it('client-side /wallet/kyc/sync applies the latest IDV when the webhook is late', async () => {
    const user = await signUp(env);
    env.plaid.completeIdv(user.id, 'success');
    const res = await request(env.app).post('/wallet/kyc/sync').set(auth(user)).expect(200);
    expect(res.body).toEqual({ kycStatus: 'APPROVED', tier: 'TIER_1_VERIFIED' });
  });
});

describe('Plaid webhook signature verification', () => {
  const body = JSON.stringify({ webhook_type: 'IDENTITY_VERIFICATION', webhook_code: 'STATUS_UPDATED', identity_verification_id: 'idv_x' });

  it('rejects a missing header', async () => {
    const res = await request(env.app).post('/webhooks/plaid').set('Content-Type', 'application/json').send(body);
    expect(res.body.error).toBe('WEBHOOK_SIGNATURE_MISSING');
  });

  it('rejects a JWT signed by another key', async () => {
    const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    const res = await request(env.app)
      .post('/webhooks/plaid')
      .set('Content-Type', 'application/json')
      .set('Plaid-Verification', plaidWebhookJwt(env.plaid, body, { key: other }))
      .send(body);
    expect(res.body.error).toBe('WEBHOOK_SIGNATURE_INVALID');
  });

  it('rejects a tampered body', async () => {
    const jwt = plaidWebhookJwt(env.plaid, body);
    const res = await request(env.app).post('/webhooks/plaid').set('Content-Type', 'application/json').set('Plaid-Verification', jwt).send(body.replace('idv_x', 'idv_y'));
    expect(res.body.error).toBe('WEBHOOK_BODY_MISMATCH');
  });

  it('rejects stale (replayed) webhooks', async () => {
    const res = await request(env.app)
      .post('/webhooks/plaid')
      .set('Content-Type', 'application/json')
      .set('Plaid-Verification', plaidWebhookJwt(env.plaid, body, { iat: Math.floor(Date.now() / 1000) - 600 }))
      .send(body);
    expect(res.body.error).toBe('WEBHOOK_STALE');
  });

  it('accepts and ignores unknown webhook types', async () => {
    await sendPlaidWebhook(env, { webhook_type: 'ITEM', webhook_code: 'PENDING_EXPIRATION', item_id: 'x' }).expect(200);
  });
});
