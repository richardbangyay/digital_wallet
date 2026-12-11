import type { PoolClient } from 'pg';
import type { Logger } from 'pino';
import type { Db, Queryable } from '../lib/db';
import { AppError, badRequest, forbidden, notFound, unprocessable } from '../lib/errors';
import { centsToDecimalString, toCentsNumber } from '../lib/money';
import type { EnvelopeCrypto } from './envelopeCrypto';
import type { LedgerService, TransactionRow } from './ledgerService';
import type { PlaidGateway } from './plaidGateway';
import { writeAudit } from './auditService';
import { enforceLimits, lockUser } from './velocityService';
import { AML_RULES, LIMITS } from './limits';

export interface RequestContext {
  userId: string;
  deviceIdentifier: string;
  ip?: string | null;
  userAgent?: string | null;
}

interface UserRow {
  id: string;
  phone_e164: string;
  handle: string | null;
  full_name: string | null;
  tier: 'TIER_0_UNVERIFIED' | 'TIER_1_VERIFIED' | 'SUSPENDED';
  kyc_status: string;
}

export function serializeTx(tx: TransactionRow, viewerUserId?: string) {
  const direction =
    viewerUserId && tx.recipient_user_id === viewerUserId && tx.sender_user_id !== viewerUserId
      ? 'IN'
      : viewerUserId && tx.sender_user_id === viewerUserId
        ? 'OUT'
        : undefined;
  return {
    id: tx.id,
    type: tx.tx_type,
    status: tx.status,
    amountCents: toCentsNumber(tx.amount_cents),
    currency: tx.currency,
    direction,
    note: tx.note,
    senderUserId: tx.sender_user_id,
    recipientUserId: tx.recipient_user_id,
    reversesTransactionId: tx.reverses_transaction_id,
    failureReason: tx.failure_reason,
    createdAt: tx.created_at,
    settledAt: tx.settled_at,
  };
}

/** Cash-in, cash-out, P2P and the ACH settlement state machine. */
export class WalletService {
  constructor(
    private readonly db: Db,
    private readonly ledger: LedgerService,
    private readonly plaid: PlaidGateway,
    private readonly crypto: EnvelopeCrypto,
    private readonly logger: Logger,
  ) {}

  private scopedKey(userId: string, key: string) {
    return `${userId}:${key}`;
  }

  private async loadUser(userId: string, q: Queryable = this.db): Promise<UserRow> {
    const { rows } = await q.query(`SELECT id, phone_e164, handle, full_name, tier, kyc_status FROM users WHERE id = $1`, [userId]);
    if (!rows[0]) throw notFound('USER_NOT_FOUND');
    return rows[0];
  }

  private assertCanMoveMoney(user: UserRow) {
    if (user.tier === 'SUSPENDED') throw forbidden('ACCOUNT_SUSPENDED', 'This account is frozen. Contact support.');
    if (user.tier !== 'TIER_1_VERIFIED') throw forbidden('KYC_REQUIRED', 'Verify your identity before adding or moving money.');
  }

  private async deviceRowId(q: PoolClient, userId: string, deviceIdentifier: string): Promise<string | null> {
    const { rows } = await q.query(`SELECT id FROM user_devices WHERE user_id = $1 AND device_identifier = $2`, [userId, deviceIdentifier]);
    return rows[0]?.id ?? null;
  }

  async summary(userId: string) {
    const user = await this.loadUser(userId);
    const { rows } = await this.db.query(`SELECT id, cached_balance_cents, currency FROM ledger_accounts WHERE user_id = $1 AND account_type = 'USER_WALLET'`, [userId]);
    const wallet = rows[0];
    return {
      tier: user.tier,
      kycStatus: user.kyc_status,
      canMoveMoney: user.tier === 'TIER_1_VERIFIED' && !!wallet,
      balanceCents: wallet ? toCentsNumber(wallet.cached_balance_cents) : 0,
      currency: wallet?.currency ?? 'USD',
    };
  }

  async history(userId: string, opts: { limit: number; before?: string }) {
    const params: unknown[] = [userId, opts.limit];
    let cursorSql = '';
    if (opts.before) {
      params.push(opts.before);
      cursorSql = `AND created_at < $3`;
    }
    const { rows } = await this.db.query<TransactionRow>(
      `SELECT * FROM transactions
        WHERE (sender_user_id = $1 OR recipient_user_id = $1) ${cursorSql}
        ORDER BY created_at DESC
        LIMIT $2`,
      params,
    );
    // Show counterparties by handle/name only (never phone numbers of other users).
    const ids = [...new Set(rows.flatMap((r) => [r.sender_user_id, r.recipient_user_id]).filter((x): x is string => !!x && x !== userId))];
    const people = new Map<string, { handle: string | null; fullName: string | null }>();
    if (ids.length) {
      const { rows: us } = await this.db.query(`SELECT id, handle, full_name FROM users WHERE id = ANY($1::uuid[])`, [ids]);
      for (const u of us) people.set(u.id, { handle: u.handle, fullName: u.full_name });
    }
    const items = rows.map((r) => {
      const s = serializeTx(r, userId);
      const otherId = s.direction === 'IN' ? r.sender_user_id : r.recipient_user_id;
      return { ...s, counterparty: otherId && otherId !== userId ? people.get(otherId) ?? null : null };
    });
    const last = rows[rows.length - 1];
    return { items, nextCursor: rows.length === opts.limit && last ? new Date(last.created_at).toISOString() : null };
  }

  // ---------------------------------------------------------------- bank accounts (Plaid Auth)

  async linkBankAccount(ctx: RequestContext, p: { publicToken: string; accountId: string; institutionName?: string | null }) {
    const user = await this.loadUser(ctx.userId);
    this.assertCanMoveMoney(user);
    const { accessToken, itemId } = await this.plaid.exchangePublicToken(p.publicToken);
    const meta = await this.plaid.getAccountMask(accessToken, p.accountId);
    const encrypted = await this.crypto.encrypt(accessToken);
    return this.db.transaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO plaid_items (user_id, plaid_item_id, encrypted_access_token, institution_name, account_id, account_mask)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (plaid_item_id) DO UPDATE
           SET encrypted_access_token = EXCLUDED.encrypted_access_token, account_id = EXCLUDED.account_id,
               account_mask = EXCLUDED.account_mask, status = 'ACTIVE'
           WHERE plaid_items.user_id = EXCLUDED.user_id
         RETURNING id, institution_name, account_mask, status, created_at`,
        [ctx.userId, itemId, encrypted, p.institutionName ?? meta.institutionName, p.accountId, meta.mask],
      );
      if (!rows[0]) throw forbidden('BANK_ITEM_OWNED_BY_ANOTHER_USER');
      await writeAudit(client, {
        actorType: 'USER',
        actorId: ctx.userId,
        action: 'BANK_ACCOUNT_LINKED',
        entityType: 'PLAID_ITEM',
        entityId: rows[0].id,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
        metadata: { institution: rows[0].institution_name, mask: rows[0].account_mask },
      });
      return { id: rows[0].id, institutionName: rows[0].institution_name, mask: rows[0].account_mask, status: rows[0].status };
    });
  }

  async listBankAccounts(userId: string) {
    const { rows } = await this.db.query(
      `SELECT id, institution_name, account_mask, status, created_at FROM plaid_items WHERE user_id = $1 AND status = 'ACTIVE' ORDER BY created_at DESC`,
      [userId],
    );
    return rows.map((r) => ({ id: r.id, institutionName: r.institution_name, mask: r.account_mask, status: r.status, createdAt: r.created_at }));
  }

  private async loadBankItem(userId: string, plaidItemId: string) {
    const { rows } = await this.db.query(`SELECT * FROM plaid_items WHERE id = $1 AND user_id = $2 AND status = 'ACTIVE'`, [plaidItemId, userId]);
    if (!rows[0]) throw notFound('BANK_ACCOUNT_NOT_FOUND');
    return { ...rows[0], accessToken: await this.crypto.decrypt(rows[0].encrypted_access_token) };
  }

  // ---------------------------------------------------------------- cash-in (ACH debit from user's bank)

  async cashIn(ctx: RequestContext, p: { plaidItemId: string; amountCents: number; idempotencyKey: string }) {
    const user = await this.loadUser(ctx.userId);
    this.assertCanMoveMoney(user);
    const item = await this.loadBankItem(ctx.userId, p.plaidItemId);
    const walletId = await this.ledger.walletAccountId(ctx.userId);
    if (!walletId) throw forbidden('WALLET_NOT_PROVISIONED');

    // 1. Record intent first (PENDING, idempotent, limit-checked) so a crash after calling Plaid can't lose track of money.
    const { tx, replayed } = await this.db.transaction(async (client) => {
      await lockUser(client, ctx.userId);
      const existing = await client.query(`SELECT 1 FROM transactions WHERE idempotency_key = $1`, [this.scopedKey(ctx.userId, p.idempotencyKey)]);
      if (!existing.rowCount) await enforceLimits(client, ctx.userId, 'cashIn', p.amountCents);
      const res = await this.ledger.insertTransaction(client, {
        idempotencyKey: this.scopedKey(ctx.userId, p.idempotencyKey),
        txType: 'CASH_IN',
        amountCents: p.amountCents,
        recipientUserId: ctx.userId,
        plaidItemId: item.id,
        ipAddress: ctx.ip,
        deviceId: await this.deviceRowId(client, ctx.userId, ctx.deviceIdentifier),
      });
      if (!res.replayed && p.amountCents >= AML_RULES.largeCashInCents) {
        await this.raiseFlag(client, ctx.userId, res.tx.id, 'LARGE_CASH_IN', { amountCents: p.amountCents });
      }
      return res;
    });
    if (replayed) return serializeTx(tx, ctx.userId);

    // 2. Ask Plaid to pull the funds.
    try {
      const auth = await this.plaid.authorizeTransfer({
        accessToken: item.accessToken,
        accountId: item.account_id,
        direction: 'debit',
        amount: centsToDecimalString(p.amountCents),
        legalName: user.full_name ?? 'PulseWallet User',
        idempotencyKey: tx.id,
      });
      if (auth.decision !== 'approved') {
        await this.failTx(tx.id, `Transfer ${auth.decision}: ${auth.rationale ?? 'no reason given'}`);
        throw unprocessable('TRANSFER_DECLINED', auth.rationale ?? 'The bank transfer was declined', { decision: auth.decision });
      }
      const transfer = await this.plaid.createTransfer({
        accessToken: item.accessToken,
        accountId: item.account_id,
        authorizationId: auth.authorizationId,
        description: 'Wallet cash-in',
        idempotencyKey: tx.id,
      });
      const { rows } = await this.db.query<TransactionRow>(`UPDATE transactions SET plaid_transfer_id = $2 WHERE id = $1 RETURNING *`, [tx.id, transfer.transferId]);
      await writeAudit(this.db, {
        actorType: 'USER',
        actorId: ctx.userId,
        action: 'CASH_IN_INITIATED',
        entityType: 'TRANSACTION',
        entityId: tx.id,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
        metadata: { amountCents: p.amountCents, plaidTransferId: transfer.transferId },
      });
      return serializeTx(rows[0], ctx.userId);
    } catch (err) {
      if (err instanceof AppError) throw err;
      this.logger.error({ err, txId: tx.id }, 'Plaid cash-in failed');
      await this.failTx(tx.id, 'Bank transfer could not be started');
      throw new AppError(502, 'BANK_TRANSFER_UNAVAILABLE', 'We could not reach your bank. No money was moved.');
    }
  }

  private async failTx(txId: string, reason: string) {
    await this.db.query(`UPDATE transactions SET status = 'FAILED', failure_reason = $2 WHERE id = $1 AND status = 'PENDING'`, [txId, reason.slice(0, 255)]);
  }

  // ---------------------------------------------------------------- cash-out (ACH credit to user's bank)

  async cashOut(ctx: RequestContext, p: { plaidItemId: string; amountCents: number; idempotencyKey: string }) {
    const user = await this.loadUser(ctx.userId);
    this.assertCanMoveMoney(user);
    const item = await this.loadBankItem(ctx.userId, p.plaidItemId);
    const walletId = await this.ledger.walletAccountId(ctx.userId);
    if (!walletId) throw forbidden('WALLET_NOT_PROVISIONED');
    const clearingId = await this.ledger.systemAccountId('SYSTEM_CLEARING_ACH');

    // Funds leave the wallet immediately (held in ACH clearing) so they can't be spent twice while the ACH is in flight.
    const { tx, replayed } = await this.db.transaction(async (client) => {
      await lockUser(client, ctx.userId);
      const key = this.scopedKey(ctx.userId, p.idempotencyKey);
      const existing = await client.query(`SELECT 1 FROM transactions WHERE idempotency_key = $1`, [key]);
      if (!existing.rowCount) await enforceLimits(client, ctx.userId, 'cashOut', p.amountCents);
      const res = await this.ledger.insertTransaction(client, {
        idempotencyKey: key,
        txType: 'CASH_OUT',
        amountCents: p.amountCents,
        senderUserId: ctx.userId,
        plaidItemId: item.id,
        ipAddress: ctx.ip,
        deviceId: await this.deviceRowId(client, ctx.userId, ctx.deviceIdentifier),
      });
      if (res.replayed) return res;
      await this.ledger.postLegs(client, res.tx.id, walletId, clearingId, p.amountCents);
      const posted = await this.ledger.markPosted(client, res.tx.id, false);
      await this.checkRapidInOut(client, ctx.userId, posted);
      return { tx: posted, replayed: false };
    });
    if (replayed) return serializeTx(tx, ctx.userId);

    try {
      const auth = await this.plaid.authorizeTransfer({
        accessToken: item.accessToken,
        accountId: item.account_id,
        direction: 'credit',
        amount: centsToDecimalString(p.amountCents),
        legalName: user.full_name ?? 'PulseWallet User',
        idempotencyKey: tx.id,
      });
      if (auth.decision !== 'approved') {
        await this.db.transaction((c) => this.ledger.reverse(c, tx.id, `Cash-out ${auth.decision}: ${auth.rationale ?? ''}`.trim()));
        throw unprocessable('TRANSFER_DECLINED', auth.rationale ?? 'The bank transfer was declined. Your balance was restored.', { decision: auth.decision });
      }
      const transfer = await this.plaid.createTransfer({
        accessToken: item.accessToken,
        accountId: item.account_id,
        authorizationId: auth.authorizationId,
        description: 'Wallet cash-out',
        idempotencyKey: tx.id,
      });
      const { rows } = await this.db.query<TransactionRow>(`UPDATE transactions SET plaid_transfer_id = $2 WHERE id = $1 RETURNING *`, [tx.id, transfer.transferId]);
      await writeAudit(this.db, {
        actorType: 'USER',
        actorId: ctx.userId,
        action: 'CASH_OUT_INITIATED',
        entityType: 'TRANSACTION',
        entityId: tx.id,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
        metadata: { amountCents: p.amountCents, plaidTransferId: transfer.transferId },
      });
      return serializeTx(rows[0], ctx.userId);
    } catch (err) {
      if (err instanceof AppError) throw err;
      this.logger.error({ err, txId: tx.id }, 'Plaid cash-out failed; reversing');
      await this.db.transaction((c) => this.ledger.reverse(c, tx.id, 'Bank transfer could not be started'));
      throw new AppError(502, 'BANK_TRANSFER_UNAVAILABLE', 'We could not reach your bank. Your balance was restored.');
    }
  }

  // ---------------------------------------------------------------- P2P

  async resolveRecipient(recipient: string): Promise<UserRow> {
    const r = recipient.trim();
    const { rows } = r.startsWith('+')
      ? await this.db.query(`SELECT id, phone_e164, handle, full_name, tier, kyc_status FROM users WHERE phone_e164 = $1`, [r])
      : await this.db.query(`SELECT id, phone_e164, handle, full_name, tier, kyc_status FROM users WHERE lower(handle) = lower($1)`, [r.replace(/^@/, '')]);
    if (!rows[0]) throw notFound('RECIPIENT_NOT_FOUND', 'No PulseWallet user matches that handle or phone number');
    return rows[0];
  }

  async sendP2P(ctx: RequestContext, p: { recipient: string; amountCents: number; note?: string | null; idempotencyKey: string }) {
    const sender = await this.loadUser(ctx.userId);
    this.assertCanMoveMoney(sender);
    const recipient = await this.resolveRecipient(p.recipient);
    if (recipient.id === sender.id) throw badRequest('CANNOT_PAY_SELF');
    if (recipient.tier !== 'TIER_1_VERIFIED') throw unprocessable('RECIPIENT_CANNOT_RECEIVE', 'This user cannot receive money yet');

    const [fromId, toId] = await Promise.all([this.ledger.walletAccountId(sender.id), this.ledger.walletAccountId(recipient.id)]);
    if (!fromId || !toId) throw unprocessable('WALLET_NOT_PROVISIONED');

    const key = this.scopedKey(ctx.userId, p.idempotencyKey);
    const { tx } = await this.db.transaction(async (client) => {
      await lockUser(client, ctx.userId);
      const existing = await client.query(`SELECT 1 FROM transactions WHERE idempotency_key = $1`, [key]);
      if (!existing.rowCount) await enforceLimits(client, ctx.userId, 'p2p', p.amountCents);
      const res = await this.ledger.insertTransaction(client, {
        idempotencyKey: key,
        txType: 'P2P_TRANSFER',
        amountCents: p.amountCents,
        senderUserId: sender.id,
        recipientUserId: recipient.id,
        note: p.note ?? null,
        ipAddress: ctx.ip,
        deviceId: await this.deviceRowId(client, ctx.userId, ctx.deviceIdentifier),
      });
      if (res.replayed) return res;
      await this.ledger.postLegs(client, res.tx.id, fromId, toId, p.amountCents, { maxCreditWalletBalanceCents: LIMITS.TIER_1_VERIFIED.maxBalance });
      const posted = await this.ledger.markPosted(client, res.tx.id, true);
      await writeAudit(client, {
        actorType: 'USER',
        actorId: ctx.userId,
        action: 'P2P_SENT',
        entityType: 'TRANSACTION',
        entityId: posted.id,
        ipAddress: ctx.ip,
        userAgent: ctx.userAgent,
        metadata: { amountCents: p.amountCents, recipientUserId: recipient.id },
      });
      return { tx: posted, replayed: false };
    });
    return { ...serializeTx(tx, ctx.userId), counterparty: { handle: recipient.handle, fullName: recipient.full_name } };
  }

  // ---------------------------------------------------------------- AML flags

  private async raiseFlag(client: PoolClient, userId: string, txId: string | null, rule: string, metadata: Record<string, unknown>) {
    await client.query(`INSERT INTO compliance_flags (user_id, transaction_id, rule, metadata) VALUES ($1, $2, $3, $4)`, [userId, txId, rule, JSON.stringify(metadata)]);
    await writeAudit(client, { actorType: 'SYSTEM', action: 'COMPLIANCE_FLAG_RAISED', entityType: 'USER', entityId: userId, metadata: { rule, txId, ...metadata } });
  }

  /** Spec §6: flag rapid cash-in -> cash-out structuring patterns for admin review. */
  private async checkRapidInOut(client: PoolClient, userId: string, cashOut: TransactionRow) {
    const { rows } = await client.query(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM transactions
        WHERE recipient_user_id = $1 AND tx_type = 'CASH_IN' AND status IN ('PENDING', 'POSTED')
          AND created_at >= NOW() - make_interval(hours => $2)`,
      [userId, AML_RULES.rapidInOutWindowHours],
    );
    const cashIns = BigInt(rows[0].total);
    const amount = BigInt(cashOut.amount_cents);
    if (cashIns > 0n && amount >= BigInt(AML_RULES.rapidInOutMinCents) && Number(amount) >= Number(cashIns) * AML_RULES.rapidInOutRatio) {
      await this.raiseFlag(client, userId, cashOut.id, 'RAPID_CASH_IN_CASH_OUT', {
        cashOutCents: cashOut.amount_cents,
        cashInLast24hCents: cashIns.toString(),
      });
    }
  }

  // ---------------------------------------------------------------- ACH settlement state machine

  /**
   * Pulls new events from Plaid /transfer/event/sync and applies them. Each event is applied in its own DB
   * transaction together with the cursor update, so a crash mid-batch never applies an event twice.
   */
  async processTransferEvents(): Promise<number> {
    let applied = 0;
    for (;;) {
      const { rows } = await this.db.query(`SELECT value FROM plaid_sync_state WHERE key = 'transfer_events_after_id'`);
      const afterId = rows[0] ? Number(rows[0].value) : 0;
      const { events, hasMore } = await this.plaid.syncTransferEvents(afterId);
      for (const ev of events) {
        await this.db.transaction(async (client) => {
          // Re-check the cursor under lock: another worker may have applied this event already.
          await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('plaid-transfer-sync', 0))`);
          const cur = await client.query(`SELECT value FROM plaid_sync_state WHERE key = 'transfer_events_after_id'`);
          if (cur.rows[0] && Number(cur.rows[0].value) >= ev.eventId) return;
          await this.applyTransferEvent(client, ev.transferId, ev.eventType, ev.failureReason ?? null);
          await client.query(
            `INSERT INTO plaid_sync_state (key, value, updated_at) VALUES ('transfer_events_after_id', $1, NOW())
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
            [String(ev.eventId)],
          );
          applied++;
        });
      }
      if (!hasMore || events.length === 0) break;
    }
    return applied;
  }

  async applyTransferEvent(client: PoolClient, transferId: string, eventType: string, failureReason: string | null) {
    const { rows } = await client.query<TransactionRow>(`SELECT * FROM transactions WHERE plaid_transfer_id = $1 FOR UPDATE`, [transferId]);
    const tx = rows[0];
    if (!tx) {
      this.logger.warn({ transferId, eventType }, 'transfer event for unknown transfer');
      return;
    }
    const clearingId = await this.ledger.systemAccountId('SYSTEM_CLEARING_ACH', client);
    const audit = (action: string, extra: Record<string, unknown> = {}) =>
      writeAudit(client, { actorType: 'WEBHOOK', action, entityType: 'TRANSACTION', entityId: tx.id, metadata: { transferId, eventType, ...extra } });

    if (tx.tx_type === 'CASH_IN') {
      const walletId = await this.ledger.walletAccountId(tx.recipient_user_id!, client);
      if ((eventType === 'settled' || eventType === 'funds_available') && tx.status === 'PENDING') {
        await this.ledger.postPending(client, tx.id, clearingId, walletId!);
        await audit('CASH_IN_SETTLED');
      } else if ((eventType === 'failed' || eventType === 'cancelled' || eventType === 'returned') && tx.status === 'PENDING') {
        await client.query(`UPDATE transactions SET status = 'FAILED', failure_reason = $2 WHERE id = $1`, [tx.id, failureReason ?? eventType]);
        await audit('CASH_IN_FAILED', { failureReason });
      } else if (eventType === 'returned' && tx.status === 'POSTED') {
        // ACH return after we already credited the wallet: claw it back. If the user already spent it,
        // the wallet can't go negative, so the shortfall is flagged for compliance to recover.
        await client.query('SAVEPOINT reverse_cash_in');
        try {
          await this.ledger.reverse(client, tx.id, `ACH return: ${failureReason ?? 'returned'}`);
          await client.query('RELEASE SAVEPOINT reverse_cash_in');
          await audit('CASH_IN_RETURNED', { failureReason });
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT reverse_cash_in');
          if (!(err instanceof AppError && err.code === 'INSUFFICIENT_FUNDS')) throw err;
          await this.raiseFlag(client, tx.recipient_user_id!, tx.id, 'ACH_RETURN_SHORTFALL', { amountCents: tx.amount_cents, failureReason });
        }
      }
    } else if (tx.tx_type === 'CASH_OUT') {
      if (eventType === 'settled' && tx.status === 'POSTED') {
        await client.query(`UPDATE transactions SET settled_at = NOW() WHERE id = $1`, [tx.id]);
        await audit('CASH_OUT_SETTLED');
      } else if ((eventType === 'failed' || eventType === 'cancelled' || eventType === 'returned') && tx.status === 'POSTED') {
        await this.ledger.reverse(client, tx.id, `Cash-out ${eventType}: ${failureReason ?? ''}`.trim());
        await audit('CASH_OUT_REVERSED', { failureReason });
      }
    }
  }
}
