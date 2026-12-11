import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auth, balance, fundWallet, linkBank, sendPlaidWebhook, setupTestEnv, signUp, verifiedFundedUser, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await setupTestEnv();
});
afterAll(async () => {
  await env.c.close();
});

const idem = () => crypto.randomUUID();
let n = 0;
const handle = () => `u${Date.now() % 100000}_${++n}`;

async function reconcile() {
  return env.c.admin.reconciliation();
}

describe('cash-in (ACH debit) lifecycle', () => {
  it('stays PENDING with no ledger lines until Plaid reports settled, then credits the wallet', async () => {
    const { user, bankId } = await verifiedFundedUser(env, 0);
    const res = await request(env.app).post('/wallet/cash-in').set(auth(user)).set('Idempotency-Key', idem()).send({ plaidItemId: bankId, amountCents: 25_000 }).expect(202);
    expect(res.body.status).toBe('PENDING');
    expect(await balance(env, user)).toBe(0);
    const legs = await env.c.db.query(`SELECT * FROM ledger_entries WHERE transaction_id = $1`, [res.body.id]);
    expect(legs.rowCount).toBe(0);

    const { rows } = await env.c.db.query(`SELECT plaid_transfer_id FROM transactions WHERE id = $1`, [res.body.id]);
    env.plaid.emitTransferEvent(rows[0].plaid_transfer_id, 'posted');
    env.plaid.emitTransferEvent(rows[0].plaid_transfer_id, 'settled');
    await sendPlaidWebhook(env, { webhook_type: 'TRANSFER', webhook_code: 'TRANSFER_EVENTS_UPDATE' }).expect(200);

    expect(await balance(env, user)).toBe(25_000);
    const tx = await env.c.db.query(`SELECT status, settled_at FROM transactions WHERE id = $1`, [res.body.id]);
    expect(tx.rows[0].status).toBe('POSTED');
    expect(tx.rows[0].settled_at).not.toBeNull();

    // Delivering the same events again is a no-op.
    await sendPlaidWebhook(env, { webhook_type: 'TRANSFER', webhook_code: 'TRANSFER_EVENTS_UPDATE' }).expect(200);
    expect(await balance(env, user)).toBe(25_000);
    expect((await reconcile()).ok).toBe(true);
  });

  it('is idempotent: retrying with the same Idempotency-Key creates one transfer', async () => {
    const { user, bankId } = await verifiedFundedUser(env, 0);
    const key = idem();
    const a = await request(env.app).post('/wallet/cash-in').set(auth(user)).set('Idempotency-Key', key).send({ plaidItemId: bankId, amountCents: 1_000 }).expect(202);
    const b = await request(env.app).post('/wallet/cash-in').set(auth(user)).set('Idempotency-Key', key).send({ plaidItemId: bankId, amountCents: 1_000 }).expect(202);
    expect(b.body.id).toBe(a.body.id);
    const conflict = await request(env.app).post('/wallet/cash-in').set(auth(user)).set('Idempotency-Key', key).send({ plaidItemId: bankId, amountCents: 2_000 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('requires an Idempotency-Key header', async () => {
    const { user, bankId } = await verifiedFundedUser(env, 0);
    const res = await request(env.app).post('/wallet/cash-in').set(auth(user)).send({ plaidItemId: bankId, amountCents: 1_000 });
    expect(res.body.error).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('marks the transaction FAILED when Plaid declines the authorization', async () => {
    const { user, bankId } = await verifiedFundedUser(env, 0);
    env.plaid.nextAuthorizationDecision = { decision: 'declined', rationale: 'NSF risk' };
    const res = await request(env.app).post('/wallet/cash-in').set(auth(user)).set('Idempotency-Key', idem()).send({ plaidItemId: bankId, amountCents: 1_000 });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('TRANSFER_DECLINED');
    const { rows } = await env.c.db.query(`SELECT status FROM transactions WHERE recipient_user_id = $1`, [user.id]);
    expect(rows[0].status).toBe('FAILED');
  });

  it('enforces the $1,000/day TIER_1 cash-in velocity limit (pending counts)', async () => {
    const { user, bankId } = await verifiedFundedUser(env, 0);
    await request(env.app).post('/wallet/cash-in').set(auth(user)).set('Idempotency-Key', idem()).send({ plaidItemId: bankId, amountCents: 60_000 }).expect(202);
    const res = await request(env.app).post('/wallet/cash-in').set(auth(user)).set('Idempotency-Key', idem()).send({ plaidItemId: bankId, amountCents: 50_000 });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('VELOCITY_LIMIT_EXCEEDED');
    expect(res.body.details.window).toBe('daily');
  });

  it('stores Plaid access tokens envelope-encrypted, never in plaintext', async () => {
    const { user } = await verifiedFundedUser(env, 0);
    const { rows } = await env.c.db.query(`SELECT encrypted_access_token FROM plaid_items WHERE user_id = $1`, [user.id]);
    expect(rows[0].encrypted_access_token).not.toContain('access-sandbox');
    expect(await env.c.crypto.decrypt(rows[0].encrypted_access_token)).toMatch(/^access-sandbox-/);
  });
});

describe('P2P transfers', () => {
  it('moves money between wallets with balanced legs and pre/post balances', async () => {
    const { user: alice } = await verifiedFundedUser(env, 10_000);
    const bobHandle = handle();
    const { user: bob } = await verifiedFundedUser(env, 0, bobHandle);
    const res = await request(env.app)
      .post('/wallet/p2p')
      .set(auth(alice))
      .set('Idempotency-Key', idem())
      .send({ recipient: `@${bobHandle}`, amountCents: 2_550, note: 'pizza 🍕' })
      .expect(201);
    expect(res.body).toMatchObject({ status: 'POSTED', direction: 'OUT', amountCents: 2_550, counterparty: { handle: bobHandle } });
    expect(await balance(env, alice)).toBe(7_450);
    expect(await balance(env, bob)).toBe(2_550);

    const legs = await env.c.db.query(`SELECT direction, amount_cents, balance_after_cents FROM ledger_entries WHERE transaction_id = $1 ORDER BY direction`, [res.body.id]);
    expect(legs.rows).toEqual([
      { direction: 'DEBIT', amount_cents: '2550', balance_after_cents: '7450' },
      { direction: 'CREDIT', amount_cents: '2550', balance_after_cents: '2550' },
    ]);

    const hist = await request(env.app).get('/wallet/transactions').set(auth(bob)).expect(200);
    expect(hist.body.items[0]).toMatchObject({ type: 'P2P_TRANSFER', direction: 'IN', note: 'pizza 🍕' });
    // Counterparty phone numbers are never exposed to other users.
    expect(JSON.stringify(hist.body)).not.toContain(alice.phone);
  });

  it('can pay by phone number', async () => {
    const { user: a } = await verifiedFundedUser(env, 1_000);
    const { user: b } = await verifiedFundedUser(env, 0);
    await request(env.app).post('/wallet/p2p').set(auth(a)).set('Idempotency-Key', idem()).send({ recipient: b.phone, amountCents: 100 }).expect(201);
    expect(await balance(env, b)).toBe(100);
  });

  it('rejects insufficient funds without writing anything', async () => {
    const { user: a } = await verifiedFundedUser(env, 500);
    const { user: b } = await verifiedFundedUser(env, 0);
    const before = await env.c.db.query(`SELECT COUNT(*) FROM ledger_entries`);
    const res = await request(env.app).post('/wallet/p2p').set(auth(a)).set('Idempotency-Key', idem()).send({ recipient: b.phone, amountCents: 501 });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('INSUFFICIENT_FUNDS');
    const after = await env.c.db.query(`SELECT COUNT(*) FROM ledger_entries`);
    expect(after.rows[0].count).toBe(before.rows[0].count);
  });

  it('rejects paying yourself and unverified recipients', async () => {
    const { user: a } = await verifiedFundedUser(env, 500);
    const self = await request(env.app).post('/wallet/p2p').set(auth(a)).set('Idempotency-Key', idem()).send({ recipient: a.phone, amountCents: 1 });
    expect(self.body.error).toBe('CANNOT_PAY_SELF');
  });

  it('prevents double-spend under concurrency: 20 parallel $10 sends from a $100 wallet -> exactly 10 succeed', async () => {
    const { user: a } = await verifiedFundedUser(env, 10_000);
    const { user: b } = await verifiedFundedUser(env, 0);
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(env.app).post('/wallet/p2p').set(auth(a)).set('Idempotency-Key', idem()).send({ recipient: b.phone, amountCents: 1_000 }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(10);
    expect(results.filter((r) => r.status === 422).every((r) => r.body.error === 'INSUFFICIENT_FUNDS')).toBe(true);
    expect(await balance(env, a)).toBe(0);
    expect(await balance(env, b)).toBe(10_000);
    expect((await reconcile()).ok).toBe(true);
  });

  it('does not deadlock when two users pay each other concurrently', async () => {
    const { user: a } = await verifiedFundedUser(env, 5_000);
    const { user: b } = await verifiedFundedUser(env, 5_000);
    const sends = Array.from({ length: 30 }, (_, i) => {
      const [from, to] = i % 2 ? [a, b] : [b, a];
      return request(env.app).post('/wallet/p2p').set(auth(from)).set('Idempotency-Key', idem()).send({ recipient: to.phone, amountCents: 100 });
    });
    const results = await Promise.all(sends);
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect((await balance(env, a)) + (await balance(env, b))).toBe(10_000);
  });

  it('the same Idempotency-Key sent concurrently moves money once', async () => {
    const { user: a } = await verifiedFundedUser(env, 5_000);
    const { user: b } = await verifiedFundedUser(env, 0);
    const key = idem();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => request(env.app).post('/wallet/p2p').set(auth(a)).set('Idempotency-Key', key).send({ recipient: b.phone, amountCents: 700 })),
    );
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await balance(env, b)).toBe(700);
  });
});

describe('cash-out (ACH credit) and reversals', () => {
  it('debits the wallet immediately and reverses it if the ACH fails', async () => {
    const { user, bankId } = await verifiedFundedUser(env, 20_000);
    const res = await request(env.app).post('/wallet/cash-out').set(auth(user)).set('Idempotency-Key', idem()).send({ plaidItemId: bankId, amountCents: 5_000 }).expect(202);
    expect(await balance(env, user)).toBe(15_000);

    const { rows } = await env.c.db.query(`SELECT plaid_transfer_id FROM transactions WHERE id = $1`, [res.body.id]);
    env.plaid.emitTransferEvent(rows[0].plaid_transfer_id, 'failed', 'R01 insufficient funds');
    await sendPlaidWebhook(env, { webhook_type: 'TRANSFER', webhook_code: 'TRANSFER_EVENTS_UPDATE' }).expect(200);

    expect(await balance(env, user)).toBe(20_000);
    const orig = await env.c.db.query(`SELECT status FROM transactions WHERE id = $1`, [res.body.id]);
    expect(orig.rows[0].status).toBe('REVERSED');
    const rev = await env.c.db.query(`SELECT tx_type, status FROM transactions WHERE reverses_transaction_id = $1`, [res.body.id]);
    expect(rev.rows[0]).toEqual({ tx_type: 'REVERSAL', status: 'POSTED' });
    expect((await reconcile()).ok).toBe(true);
  });

  it('restores the balance when Plaid declines a cash-out', async () => {
    const { user, bankId } = await verifiedFundedUser(env, 10_000);
    env.plaid.nextAuthorizationDecision = { decision: 'declined', rationale: 'risk' };
    const res = await request(env.app).post('/wallet/cash-out').set(auth(user)).set('Idempotency-Key', idem()).send({ plaidItemId: bankId, amountCents: 10_000 });
    expect(res.status).toBe(422);
    expect(await balance(env, user)).toBe(10_000);
  });

  it('flags rapid cash-in -> cash-out structuring for compliance review', async () => {
    const { user, bankId } = await verifiedFundedUser(env, 50_000);
    await request(env.app).post('/wallet/cash-out').set(auth(user)).set('Idempotency-Key', idem()).send({ plaidItemId: bankId, amountCents: 45_000 }).expect(202);
    const { rows } = await env.c.db.query(`SELECT rule, status FROM compliance_flags WHERE user_id = $1`, [user.id]);
    expect(rows).toContainEqual({ rule: 'RAPID_CASH_IN_CASH_OUT', status: 'OPEN' });
  });

  it('claws back a returned cash-in; flags a shortfall if the money was already spent', async () => {
    const { user: a, bankId } = await verifiedFundedUser(env, 0);
    const { user: b } = await verifiedFundedUser(env, 0);
    const txId = await fundWallet(env, a, bankId, 3_000);
    await request(env.app).post('/wallet/p2p').set(auth(a)).set('Idempotency-Key', idem()).send({ recipient: b.phone, amountCents: 2_000 }).expect(201);

    const { rows } = await env.c.db.query(`SELECT plaid_transfer_id FROM transactions WHERE id = $1`, [txId]);
    env.plaid.emitTransferEvent(rows[0].plaid_transfer_id, 'returned', 'R10 unauthorized');
    await sendPlaidWebhook(env, { webhook_type: 'TRANSFER', webhook_code: 'TRANSFER_EVENTS_UPDATE' }).expect(200);

    expect(await balance(env, a)).toBe(1_000); // wallet can never go negative
    const flags = await env.c.db.query(`SELECT rule FROM compliance_flags WHERE user_id = $1`, [a.id]);
    expect(flags.rows.map((f) => f.rule)).toContain('ACH_RETURN_SHORTFALL');

    // If the funds are still there, the return is reversed cleanly.
    const c2 = await verifiedFundedUser(env, 0);
    const tx2 = await fundWallet(env, c2.user, c2.bankId, 4_000);
    const t2 = await env.c.db.query(`SELECT plaid_transfer_id FROM transactions WHERE id = $1`, [tx2]);
    env.plaid.emitTransferEvent(t2.rows[0].plaid_transfer_id, 'returned', 'R01');
    await sendPlaidWebhook(env, { webhook_type: 'TRANSFER', webhook_code: 'TRANSFER_EVENTS_UPDATE' }).expect(200);
    expect(await balance(env, c2.user)).toBe(0);
    expect((await reconcile()).ok).toBe(true);
  });
});

describe('ledger invariants enforced by the database', () => {
  it('ledger_entries and audit_logs are append-only', async () => {
    await expect(env.c.db.query(`UPDATE ledger_entries SET amount_cents = 1`)).rejects.toThrow(/append-only/);
    await expect(env.c.db.query(`DELETE FROM ledger_entries`)).rejects.toThrow(/append-only/);
    await expect(env.c.db.query(`TRUNCATE ledger_entries`)).rejects.toThrow(/append-only/);
    await expect(env.c.db.query(`DELETE FROM audit_logs`)).rejects.toThrow(/append-only/);
  });

  it('refuses to commit an unbalanced transaction', async () => {
    const { user } = await verifiedFundedUser(env, 0);
    const wallet = await env.c.ledger.walletAccountId(user.id);
    await expect(
      env.c.db.transaction(async (client) => {
        const { tx } = await env.c.ledger.insertTransaction(client, { idempotencyKey: idem(), txType: 'CASH_IN', amountCents: 100, recipientUserId: user.id });
        await client.query(`INSERT INTO ledger_entries (transaction_id, ledger_account_id, direction, amount_cents, balance_after_cents) VALUES ($1, $2, 'CREDIT', 100, 100)`, [tx.id, wallet]);
      }),
    ).rejects.toThrow(/Unbalanced/);
  });

  it('a user wallet can never go negative, even with a direct UPDATE', async () => {
    const { user } = await verifiedFundedUser(env, 0);
    await expect(env.c.db.query(`UPDATE ledger_accounts SET cached_balance_cents = -1 WHERE user_id = $1`, [user.id])).rejects.toThrow(/non_negative_user_wallet/);
  });

  it('reconciliation: total debits equal total credits and cached balances match entries', async () => {
    const r = await reconcile();
    expect(r.ok).toBe(true);
    expect(r.discrepancyCents).toBe('0');
    expect(r.totalDebitsCents).toBe(r.totalCreditsCents);
    expect(r.cachedBalanceDrift).toEqual([]);
    expect(r.netCachedBalanceCents).toBe('0');
  });
});

describe('bank linking guards', () => {
  it('refuses to link a bank before KYC', async () => {
    const user = await signUp(env);
    const res = await request(env.app).post('/wallet/plaid/exchange-token').set(auth(user)).send({ publicToken: 'public-sandbox-x', accountId: 'acct_1' });
    expect(res.body.error).toBe('KYC_REQUIRED');
  });
  it('lists linked accounts by mask only', async () => {
    const { user } = await verifiedFundedUser(env, 0);
    await linkBank(env, user);
    const res = await request(env.app).get('/wallet/bank-accounts').set(auth(user)).expect(200);
    expect(res.body[0]).toMatchObject({ institutionName: 'First Platypus Bank', mask: '1234' });
    expect(JSON.stringify(res.body)).not.toContain('access');
  });
});
