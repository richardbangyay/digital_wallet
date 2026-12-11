import type { PoolClient } from 'pg';
import type { Db, Queryable } from '../lib/db';
import { AppError, conflict, unprocessable } from '../lib/errors';

export type TxType = 'CASH_IN' | 'P2P_TRANSFER' | 'CASH_OUT' | 'MERCHANT_QR' | 'REVERSAL';
export type TxStatus = 'PENDING' | 'POSTED' | 'FAILED' | 'REVERSED';
export type SystemAccountType = 'SYSTEM_CLEARING_ACH' | 'SYSTEM_FEE_REVENUE';

export interface TransactionRow {
  id: string;
  idempotency_key: string;
  tx_type: TxType;
  status: TxStatus;
  amount_cents: string;
  currency: string;
  sender_user_id: string | null;
  recipient_user_id: string | null;
  plaid_transfer_id: string | null;
  plaid_item_id: string | null;
  note: string | null;
  ip_address: string | null;
  device_id: string | null;
  reverses_transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
  settled_at: Date | null;
}

export interface NewTransaction {
  idempotencyKey: string;
  txType: TxType;
  status?: TxStatus;
  amountCents: number;
  senderUserId?: string | null;
  recipientUserId?: string | null;
  plaidItemId?: string | null;
  note?: string | null;
  ipAddress?: string | null;
  deviceId?: string | null;
  reversesTransactionId?: string | null;
}

export interface PostedLegs {
  debit: { accountId: string; balanceAfterCents: string };
  credit: { accountId: string; balanceAfterCents: string };
}

/**
 * Atomic double-entry ledger (spec §2 and §3C).
 *
 * Invariants:
 *  - every movement writes exactly one DEBIT and one CREDIT line of the same amount (DB trigger re-checks at COMMIT)
 *  - ledger_entries are append-only (DB trigger); corrections are new REVERSAL transactions
 *  - accounts are locked with SELECT ... FOR UPDATE in ascending UUID order, so two concurrent transfers
 *    between the same pair can never deadlock, and balances can never be double-spent
 *  - DEBIT decreases an account's balance, CREDIT increases it (cached_balance_cents = credits - debits)
 *  - user wallets can never go negative (app check + table CHECK constraint)
 */
export class LedgerService {
  private systemAccounts = new Map<SystemAccountType, string>();

  constructor(private readonly db: Db) {}

  async systemAccountId(type: SystemAccountType, q: Queryable = this.db): Promise<string> {
    const cached = this.systemAccounts.get(type);
    if (cached) return cached;
    const { rows } = await q.query(`SELECT id FROM ledger_accounts WHERE user_id IS NULL AND account_type = $1`, [type]);
    if (!rows[0]) throw new Error(`System account ${type} is missing; run migrations`);
    this.systemAccounts.set(type, rows[0].id);
    return rows[0].id;
  }

  async walletAccountId(userId: string, q: Queryable = this.db): Promise<string | null> {
    const { rows } = await q.query(`SELECT id FROM ledger_accounts WHERE user_id = $1 AND account_type = 'USER_WALLET'`, [userId]);
    return rows[0]?.id ?? null;
  }

  /** Idempotently creates the user's wallet account (spec: provisioned when KYC is approved). */
  async provisionWallet(userId: string, q: Queryable): Promise<string> {
    await q.query(
      `INSERT INTO ledger_accounts (user_id, account_type, currency) VALUES ($1, 'USER_WALLET', 'USD')
       ON CONFLICT (user_id, account_type) WHERE user_id IS NOT NULL DO NOTHING`,
      [userId],
    );
    return (await this.walletAccountId(userId, q))!;
  }

  /**
   * Inserts the business-level transaction row. If the idempotency key was already used, returns the
   * existing row with `replayed: true` (and refuses if the retry describes a different payment).
   */
  async insertTransaction(client: PoolClient, t: NewTransaction): Promise<{ tx: TransactionRow; replayed: boolean }> {
    const { rows } = await client.query<TransactionRow>(
      `INSERT INTO transactions
         (idempotency_key, tx_type, status, amount_cents, sender_user_id, recipient_user_id, plaid_item_id,
          note, ip_address, device_id, reverses_transaction_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *`,
      [
        t.idempotencyKey,
        t.txType,
        t.status ?? 'PENDING',
        t.amountCents,
        t.senderUserId ?? null,
        t.recipientUserId ?? null,
        t.plaidItemId ?? null,
        t.note ?? null,
        t.ipAddress ?? null,
        t.deviceId ?? null,
        t.reversesTransactionId ?? null,
      ],
    );
    if (rows[0]) return { tx: rows[0], replayed: false };

    const { rows: existing } = await client.query<TransactionRow>(`SELECT * FROM transactions WHERE idempotency_key = $1`, [t.idempotencyKey]);
    const prev = existing[0];
    if (
      !prev ||
      prev.tx_type !== t.txType ||
      BigInt(prev.amount_cents) !== BigInt(t.amountCents) ||
      (prev.sender_user_id ?? null) !== (t.senderUserId ?? null) ||
      (prev.recipient_user_id ?? null) !== (t.recipientUserId ?? null)
    ) {
      throw conflict('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
    }
    return { tx: prev, replayed: true };
  }

  /**
   * Locks both accounts, checks funds, writes the balanced DEBIT/CREDIT pair and updates cached balances.
   * Must run inside a DB transaction (pass the PoolClient).
   */
  async postLegs(
    client: PoolClient,
    transactionId: string,
    debitAccountId: string,
    creditAccountId: string,
    amountCents: number | string,
    opts: { maxCreditWalletBalanceCents?: number } = {},
  ): Promise<PostedLegs> {
    if (debitAccountId === creditAccountId) throw unprocessable('SAME_ACCOUNT', 'Cannot move money from an account to itself');
    const amount = BigInt(amountCents);
    if (amount <= 0n) throw unprocessable('INVALID_AMOUNT');

    const { rows: accounts } = await client.query(
      `SELECT id, account_type, cached_balance_cents
         FROM ledger_accounts
        WHERE id = ANY($1::uuid[])
        ORDER BY id ASC
        FOR UPDATE`,
      [[debitAccountId, creditAccountId]],
    );
    const debitAcct = accounts.find((a) => a.id === debitAccountId);
    const creditAcct = accounts.find((a) => a.id === creditAccountId);
    if (!debitAcct || !creditAcct) throw new AppError(404, 'ACCOUNT_NOT_FOUND');

    const debitBalance = BigInt(debitAcct.cached_balance_cents);
    if (debitAcct.account_type === 'USER_WALLET' && debitBalance < amount) {
      throw unprocessable('INSUFFICIENT_FUNDS', 'Your wallet balance is too low for this payment');
    }
    const newDebitBal = debitBalance - amount;
    const newCreditBal = BigInt(creditAcct.cached_balance_cents) + amount;
    if (
      opts.maxCreditWalletBalanceCents !== undefined &&
      creditAcct.account_type === 'USER_WALLET' &&
      newCreditBal > BigInt(opts.maxCreditWalletBalanceCents)
    ) {
      throw unprocessable('BALANCE_LIMIT_EXCEEDED', 'The receiving wallet would exceed its maximum balance');
    }

    await client.query(
      `INSERT INTO ledger_entries (transaction_id, ledger_account_id, direction, amount_cents, balance_after_cents)
       VALUES ($1, $2, 'DEBIT', $3, $4), ($1, $5, 'CREDIT', $3, $6)`,
      [transactionId, debitAcct.id, amount.toString(), newDebitBal.toString(), creditAcct.id, newCreditBal.toString()],
    );
    await client.query(`UPDATE ledger_accounts SET cached_balance_cents = $1 WHERE id = $2`, [newDebitBal.toString(), debitAcct.id]);
    await client.query(`UPDATE ledger_accounts SET cached_balance_cents = $1 WHERE id = $2`, [newCreditBal.toString(), creditAcct.id]);

    return {
      debit: { accountId: debitAcct.id, balanceAfterCents: newDebitBal.toString() },
      credit: { accountId: creditAcct.id, balanceAfterCents: newCreditBal.toString() },
    };
  }

  async markPosted(client: PoolClient, txId: string, settled: boolean): Promise<TransactionRow> {
    const { rows } = await client.query<TransactionRow>(
      `UPDATE transactions SET status = 'POSTED', settled_at = CASE WHEN $2 THEN NOW() ELSE settled_at END WHERE id = $1 RETURNING *`,
      [txId, settled],
    );
    return rows[0];
  }

  /**
   * The spec's single-call transfer: creates a POSTED transaction and its two legs atomically.
   * Retrying with the same idempotency key returns the original transaction without moving money twice.
   */
  async executeDoubleEntryTransfer(
    params: NewTransaction & { debitAccountId: string; creditAccountId: string },
    hooks: { beforePost?: (client: PoolClient) => Promise<void>; afterPost?: (client: PoolClient, tx: TransactionRow) => Promise<void> } = {},
  ): Promise<{ tx: TransactionRow; replayed: boolean }> {
    return this.db.transaction(async (client) => {
      await hooks.beforePost?.(client);
      const { tx, replayed } = await this.insertTransaction(client, { ...params, status: 'PENDING' });
      if (replayed) return { tx, replayed };
      await this.postLegs(client, tx.id, params.debitAccountId, params.creditAccountId, params.amountCents);
      const posted = await this.markPosted(client, tx.id, true);
      await hooks.afterPost?.(client, posted);
      return { tx: posted, replayed: false };
    });
  }

  /** Posts the legs for an existing PENDING transaction (e.g. ACH cash-in on settlement). No-op if not PENDING. */
  async postPending(client: PoolClient, txId: string, debitAccountId: string, creditAccountId: string): Promise<TransactionRow | null> {
    const { rows } = await client.query<TransactionRow>(`SELECT * FROM transactions WHERE id = $1 FOR UPDATE`, [txId]);
    const tx = rows[0];
    if (!tx || tx.status !== 'PENDING') return null;
    await this.postLegs(client, tx.id, debitAccountId, creditAccountId, tx.amount_cents);
    return this.markPosted(client, tx.id, true);
  }

  /**
   * Undoes a POSTED transaction by writing a new REVERSAL transaction with the legs flipped, then marks the
   * original REVERSED. The original ledger lines stay untouched (append-only).
   */
  async reverse(client: PoolClient, originalTxId: string, reason: string): Promise<TransactionRow> {
    const { rows } = await client.query<TransactionRow>(`SELECT * FROM transactions WHERE id = $1 FOR UPDATE`, [originalTxId]);
    const orig = rows[0];
    if (!orig) throw new AppError(404, 'TRANSACTION_NOT_FOUND');
    if (orig.status !== 'POSTED') throw conflict('NOT_REVERSIBLE', `Transaction is ${orig.status}`);

    const { rows: legs } = await client.query(`SELECT ledger_account_id, direction FROM ledger_entries WHERE transaction_id = $1`, [orig.id]);
    const origDebit = legs.find((l) => l.direction === 'DEBIT')?.ledger_account_id;
    const origCredit = legs.find((l) => l.direction === 'CREDIT')?.ledger_account_id;
    if (!origDebit || !origCredit) throw new Error(`Transaction ${orig.id} has no ledger legs`);

    const { tx } = await this.insertTransaction(client, {
      idempotencyKey: `reversal:${orig.id}`,
      txType: 'REVERSAL',
      amountCents: Number(orig.amount_cents),
      senderUserId: orig.recipient_user_id,
      recipientUserId: orig.sender_user_id,
      plaidItemId: orig.plaid_item_id,
      note: reason.slice(0, 280),
      reversesTransactionId: orig.id,
    });
    await this.postLegs(client, tx.id, origCredit, origDebit, orig.amount_cents);
    const reversal = await this.markPosted(client, tx.id, true);
    await client.query(`UPDATE transactions SET status = 'REVERSED', failure_reason = $2 WHERE id = $1`, [orig.id, reason.slice(0, 255)]);
    return reversal;
  }
}
