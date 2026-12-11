import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminAuthService, totp } from '../src/services/adminAuthService';
import { auth, balance, setupTestEnv, verifiedFundedUser, signUp, passKyc, type TestEnv } from './helpers';

let env: TestEnv;
const tokens: Record<string, string> = {};

async function makeAdmin(role: 'AUDITOR' | 'COMPLIANCE_OPS' | 'SUPER_ADMIN') {
  const email = `${role.toLowerCase()}@pulsewallet.test`;
  const password = 'a-very-long-admin-password';
  const { totpSecret } = await env.c.adminAuth.createAdmin({ email, password, role });
  const res = await request(env.app).post('/admin/auth/login').send({ email, password, totpCode: totp(totpSecret) }).expect(200);
  return { token: res.body.accessToken as string, totpSecret, email, password };
}
const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });

beforeAll(async () => {
  env = await setupTestEnv();
  for (const role of ['AUDITOR', 'COMPLIANCE_OPS', 'SUPER_ADMIN'] as const) tokens[role] = (await makeAdmin(role)).token;
});
afterAll(async () => {
  await env.c.close();
});

describe('admin authentication', () => {
  it('requires password AND a valid TOTP code', async () => {
    const { email, password, totpSecret } = { ...(await (async () => {
      const r = await env.c.adminAuth.createAdmin({ email: 'mfa@pulsewallet.test', password: 'another-long-password', role: 'AUDITOR' });
      return { email: 'mfa@pulsewallet.test', password: 'another-long-password', totpSecret: r.totpSecret };
    })()) };
    await request(env.app).post('/admin/auth/login').send({ email, password: 'wrong-password', totpCode: totp(totpSecret) }).expect(401);
    const wrongCode = totp(totpSecret) === '123456' ? '654321' : '123456';
    await request(env.app).post('/admin/auth/login').send({ email, password, totpCode: wrongCode }).expect(401);
    await request(env.app).post('/admin/auth/login').send({ email, password, totpCode: totp(totpSecret) }).expect(200);
    const { rows } = await env.c.db.query(`SELECT COUNT(*) FROM audit_logs WHERE action = 'ADMIN_LOGIN_FAILED'`);
    expect(Number(rows[0].count)).toBeGreaterThanOrEqual(2);
  });

  it('accepts the local-dev fixed code only when configured, and still checks the password', async () => {
    const email = 'devcode@pulsewallet.test';
    const password = 'dev-code-long-password';
    await env.c.adminAuth.createAdmin({ email, password, role: 'AUDITOR' });
    const withFixed = new AdminAuthService(env.c.db, env.c.redis, env.c.crypto, env.c.rateLimiter, 'x'.repeat(40), 900, undefined, '000000');
    await expect(withFixed.login({ email, password: 'wrong-password-here', totpCode: '000000' }, {})).rejects.toThrow();
    await expect(withFixed.login({ email, password, totpCode: '000000' }, {})).resolves.toHaveProperty('accessToken');
    // The default container (no ADMIN_DEV_FIXED_TOTP) does not accept it.
    await request(env.app).post('/admin/auth/login').send({ email, password, totpCode: '000000' }).expect(401);
    // Nor does the dev route reveal anything without the dev settings.
    await request(env.app).get('/dev/admin-login').expect(404);
  });

  it('rejects user tokens and anonymous calls', async () => {
    const user = await signUp(env);
    await request(env.app).get('/admin/overview').set(auth(user)).expect(401);
    await request(env.app).get('/admin/overview').expect(401);
  });
});

describe('RBAC', () => {
  it('AUDITOR is read-only', async () => {
    const { user } = await verifiedFundedUser(env, 0);
    await request(env.app).get(`/admin/users/${user.id}`).set(as('AUDITOR')).expect(200);
    const res = await request(env.app).post(`/admin/users/${user.id}/freeze`).set(as('AUDITOR')).send({ reason: 'test' });
    expect(res.status).toBe(403);
    await request(env.app).post('/admin/admins').set(as('COMPLIANCE_OPS')).send({ email: 'x@y.z', password: 'long-enough-password', role: 'AUDITOR' }).expect(403);
    await request(env.app).post('/admin/admins').set(as('SUPER_ADMIN')).send({ email: 'new@pulsewallet.test', password: 'long-enough-password', role: 'AUDITOR' }).expect(201);
  });

  it('COMPLIANCE_OPS freeze blocks money movement and revokes live sessions; unfreeze restores the tier', async () => {
    const { user } = await verifiedFundedUser(env, 1_000);
    const res = await request(env.app).post(`/admin/users/${user.id}/freeze`).set(as('COMPLIANCE_OPS')).send({ reason: 'suspicious velocity' }).expect(200);
    expect(res.body.sessionsRevoked).toBeGreaterThanOrEqual(1);
    const me = await request(env.app).get('/me').set(auth(user));
    expect(me.body.error).toBe('SESSION_EXPIRED');

    await request(env.app).post(`/admin/users/${user.id}/unfreeze`).set(as('COMPLIANCE_OPS')).send({ reason: 'cleared' }).expect(200);
    const { rows } = await env.c.db.query(`SELECT tier FROM users WHERE id = $1`, [user.id]);
    expect(rows[0].tier).toBe('TIER_1_VERIFIED');
  });

  it('frozen users cannot pay even with a fresh session', async () => {
    const { user } = await verifiedFundedUser(env, 1_000);
    const { user: other } = await verifiedFundedUser(env, 0);
    await request(env.app).post(`/admin/users/${user.id}/freeze`).set(as('SUPER_ADMIN')).send({ reason: 'test freeze' }).expect(200);
    const fresh = await env.c.sessions.create(user.id, user.deviceId);
    const res = await request(env.app)
      .post('/wallet/p2p')
      .set('Authorization', `Bearer ${fresh.accessToken}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ recipient: other.phone, amountCents: 100 });
    expect(res.body.error).toBe('ACCOUNT_SUSPENDED');
  });

  it('COMPLIANCE_OPS can approve a NEEDS_REVIEW KYC, which provisions the wallet', async () => {
    const user = await signUp(env);
    await passKyc(env, user, 'pending_review');
    await request(env.app).post(`/admin/users/${user.id}/kyc-review`).set(as('COMPLIANCE_OPS')).send({ decision: 'APPROVED', reason: 'documents verified manually' }).expect(200);
    const w = await request(env.app).get('/wallet').set(auth(user)).expect(200);
    expect(w.body).toMatchObject({ tier: 'TIER_1_VERIFIED', canMoveMoney: true });
  });
});

describe('Transaction Trace Inspector + audit-of-the-auditors', () => {
  it('shows both legs with pre/post balances, origin IP/device and idempotency key; logs ADMIN_VIEW_TX', async () => {
    const { user: a } = await verifiedFundedUser(env, 5_000);
    const { user: b } = await verifiedFundedUser(env, 0);
    const pay = await request(env.app).post('/wallet/p2p').set(auth(a)).set('Idempotency-Key', crypto.randomUUID()).send({ recipient: b.phone, amountCents: 1_200 }).expect(201);

    const res = await request(env.app).get(`/admin/transactions/${pay.body.id}`).set(as('AUDITOR')).expect(200);
    const debit = res.body.ledgerLegs.find((l: { direction: string }) => l.direction === 'DEBIT');
    expect(debit).toMatchObject({ account_type: 'USER_WALLET', amount_cents: '1200', balance_before_cents: '5000', balance_after_cents: '3800' });
    expect(res.body.origin.ipAddress).toBeTruthy();
    expect(res.body.origin.deviceIdentifier).toBe(a.deviceId);
    expect(res.body.origin.deviceKeyFingerprint).toHaveLength(64);
    expect(res.body.transaction.idempotencyKey).toContain(a.id);
    expect(res.body.sender.kycStatus).toBe('APPROVED');

    const { rows } = await env.c.db.query(`SELECT actor_type FROM audit_logs WHERE action = 'ADMIN_VIEW_TX' AND entity_id = $1`, [pay.body.id]);
    expect(rows).toHaveLength(1);
  });

  it('transaction search runs the spec audit query and logs ADMIN_SEARCH_TX', async () => {
    const res = await request(env.app).get('/admin/transactions').query({ txType: 'P2P_TRANSFER' }).set(as('AUDITOR')).expect(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items[0].double_entry_legs).toHaveLength(2);
    const { rows } = await env.c.db.query(`SELECT COUNT(*) FROM audit_logs WHERE action = 'ADMIN_SEARCH_TX'`);
    expect(Number(rows[0].count)).toBeGreaterThan(0);
  });

  it('user search logs ADMIN_SEARCH_USER', async () => {
    await request(env.app).get('/admin/users').query({ q: '+1415' }).set(as('AUDITOR')).expect(200);
    const { rows } = await env.c.db.query(`SELECT metadata FROM audit_logs WHERE action = 'ADMIN_SEARCH_USER' ORDER BY id DESC LIMIT 1`);
    expect(rows[0].metadata.q).toBe('+1415');
  });
});

describe('reconciliation, flags and exports', () => {
  it('reconciliation widget reports zero discrepancy', async () => {
    const res = await request(env.app).get('/admin/reconciliation').set(as('AUDITOR')).expect(200);
    expect(res.body).toMatchObject({ ok: true, discrepancyCents: '0' });
  });

  it('flags can be cleared by COMPLIANCE_OPS with a note', async () => {
    const { user, bankId } = await verifiedFundedUser(env, 50_000);
    await request(env.app).post('/wallet/cash-out').set(auth(user)).set('Idempotency-Key', crypto.randomUUID()).send({ plaidItemId: bankId, amountCents: 50_000 }).expect(202);
    expect(await balance(env, user)).toBe(0);
    const flags = await request(env.app).get('/admin/flags').query({ status: 'OPEN' }).set(as('AUDITOR')).expect(200);
    const flag = flags.body.find((f: { user_id: string }) => f.user_id === user.id);
    expect(flag.rule).toBe('RAPID_CASH_IN_CASH_OUT');
    await request(env.app).post(`/admin/flags/${flag.id}/resolve`).set(as('AUDITOR')).send({ status: 'CLEARED', note: 'ok' }).expect(403);
    await request(env.app).post(`/admin/flags/${flag.id}/resolve`).set(as('COMPLIANCE_OPS')).send({ status: 'CLEARED', note: 'payroll, verified' }).expect(200);
  });

  it('CSV export is HMAC-signed and audited', async () => {
    const res = await request(env.app).get('/admin/exports/transactions').query({ format: 'csv', txType: 'CASH_IN', minAmountCents: 1 }).set(as('AUDITOR')).expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const sig = res.headers['x-export-signature'].replace('hmac-sha256=', '');
    const expected = crypto.createHmac('sha256', process.env.EXPORT_SIGNING_KEY!).update(res.text).digest('hex');
    expect(sig).toBe(expected);
    expect(res.text.split('\n')[0]).toContain('idempotency_key');
    const { rows } = await env.c.db.query(`SELECT metadata FROM audit_logs WHERE action = 'ADMIN_EXPORT_TRANSACTIONS' ORDER BY id DESC LIMIT 1`);
    expect(rows[0].metadata.rowCount).toBeGreaterThan(0);
  });

  it('admin sessions expire after idle timeout', async () => {
    const admin = await makeAdmin('AUDITOR').catch(() => null);
    // Same email already exists from beforeAll; use the existing token instead.
    const token = admin?.token ?? tokens.AUDITOR;
    const { sid } = (await import('jsonwebtoken')).default.decode(token) as { sid: string };
    await env.c.redis.del(`admin_session:${sid}`);
    const res = await request(env.app).get('/admin/overview').set('Authorization', `Bearer ${token}`);
    expect(res.body.error).toBe('SESSION_EXPIRED');
  });
});
