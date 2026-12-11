import crypto from 'node:crypto';
import type { Db } from '../lib/db';
import { conflict, notFound } from '../lib/errors';
import { writeAudit } from './auditService';
import type { LedgerService } from './ledgerService';
import type { SessionService } from './sessionService';

export interface AdminActor {
  adminId: string;
  role: string;
  ip?: string | null;
  userAgent?: string | null;
}

const PAGE_SIZE = 100;

/**
 * Read paths use `readDb` (a read-only replica in production, per spec §1); every write and every
 * audit-of-the-auditors entry goes to the primary.
 */
export class AdminService {
  constructor(
    private readonly db: Db,
    private readonly readDb: Db,
    private readonly ledger: LedgerService,
    private readonly sessions: SessionService,
    private readonly exportSigningKey: string,
  ) {}

  private audit(actor: AdminActor, action: string, entityType: string, entityId: string, metadata: Record<string, unknown> = {}) {
    return writeAudit(this.db, {
      actorType: 'ADMIN',
      actorId: actor.adminId,
      action,
      entityType,
      entityId,
      ipAddress: actor.ip,
      userAgent: actor.userAgent,
      metadata: { role: actor.role, ...metadata },
    });
  }

  async overview() {
    const { rows } = await this.readDb.query(`
      SELECT
        (SELECT COUNT(*) FROM users) AS users_total,
        (SELECT COUNT(*) FROM users WHERE tier = 'TIER_1_VERIFIED') AS users_verified,
        (SELECT COUNT(*) FROM users WHERE tier = 'SUSPENDED') AS users_suspended,
        (SELECT COUNT(*) FROM users WHERE kyc_status = 'NEEDS_REVIEW') AS kyc_needs_review,
        (SELECT COUNT(*) FROM transactions WHERE created_at >= NOW() - INTERVAL '24 hours') AS tx_24h,
        (SELECT COALESCE(SUM(amount_cents), 0) FROM transactions WHERE status = 'POSTED' AND created_at >= NOW() - INTERVAL '24 hours') AS volume_24h_cents,
        (SELECT COUNT(*) FROM transactions WHERE status = 'PENDING') AS tx_pending,
        (SELECT COUNT(*) FROM compliance_flags WHERE status = 'OPEN') AS flags_open`);
    const r = rows[0];
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]));
  }

  /** Spec §5 "Detailed Audit Query". LEFT JOIN so PENDING/FAILED transactions (no legs yet) are visible too. */
  async searchTransactions(
    actor: AdminActor,
    f: { from: Date; to: Date; page: number; txType?: string; status?: string; userId?: string; q?: string },
  ) {
    const params: unknown[] = [f.from, f.to, f.page * PAGE_SIZE];
    const where: string[] = ['t.created_at >= $1', 't.created_at <= $2'];
    if (f.txType) {
      params.push(f.txType);
      where.push(`t.tx_type = $${params.length}`);
    }
    if (f.status) {
      params.push(f.status);
      where.push(`t.status = $${params.length}`);
    }
    if (f.userId) {
      params.push(f.userId);
      where.push(`(t.sender_user_id = $${params.length} OR t.recipient_user_id = $${params.length})`);
    }
    if (f.q) {
      params.push(f.q);
      where.push(`(t.id::text = $${params.length} OR t.idempotency_key LIKE '%' || $${params.length} OR t.plaid_transfer_id = $${params.length})`);
    }
    const { rows } = await this.readDb.query(
      `SELECT
         t.id AS transaction_id, t.idempotency_key, t.tx_type, t.status, t.amount_cents,
         (t.amount_cents / 100.0) AS amount_usd, t.plaid_transfer_id, host(t.ip_address) AS ip_address,
         t.created_at, t.settled_at,
         s.phone_e164 AS sender_phone, s.handle AS sender_handle, s.kyc_status AS sender_kyc_status,
         r.phone_e164 AS recipient_phone, r.handle AS recipient_handle, r.kyc_status AS recipient_kyc_status,
         COALESCE(json_agg(json_build_object(
           'ledger_entry_id', le.id, 'account_id', le.ledger_account_id, 'account_type', la.account_type,
           'direction', le.direction, 'amount_cents', le.amount_cents, 'balance_after_cents', le.balance_after_cents
         ) ORDER BY le.direction) FILTER (WHERE le.id IS NOT NULL), '[]') AS double_entry_legs
       FROM transactions t
       LEFT JOIN users s ON t.sender_user_id = s.id
       LEFT JOIN users r ON t.recipient_user_id = r.id
       LEFT JOIN ledger_entries le ON le.transaction_id = t.id
       LEFT JOIN ledger_accounts la ON la.id = le.ledger_account_id
       WHERE ${where.join(' AND ')}
       GROUP BY t.id, s.phone_e164, s.handle, s.kyc_status, r.phone_e164, r.handle, r.kyc_status
       ORDER BY t.created_at DESC
       LIMIT ${PAGE_SIZE} OFFSET $3`,
      params,
    );
    await this.audit(actor, 'ADMIN_SEARCH_TX', 'TRANSACTION', '*', { filters: { ...f, from: f.from.toISOString(), to: f.to.toISOString() }, resultCount: rows.length });
    return { items: rows, page: f.page, pageSize: PAGE_SIZE };
  }

  /** Transaction Trace Inspector (spec §5): legs with pre/post balances, Plaid/ACH info, KYC, IP, device, idempotency key. */
  async transactionTrace(actor: AdminActor, id: string) {
    const { rows } = await this.readDb.query(
      `SELECT t.*, host(t.ip_address) AS ip,
              s.phone_e164 AS sender_phone, s.handle AS sender_handle, s.full_name AS sender_name, s.kyc_status AS sender_kyc_status, s.tier AS sender_tier,
              r.phone_e164 AS recipient_phone, r.handle AS recipient_handle, r.full_name AS recipient_name, r.kyc_status AS recipient_kyc_status, r.tier AS recipient_tier,
              d.device_identifier, d.platform AS device_platform, d.last_authenticated_at AS device_last_auth,
              encode(digest(d.biometric_public_key, 'sha256'), 'hex') AS device_key_fingerprint,
              pi.institution_name, pi.account_mask, pi.plaid_item_id AS plaid_item_external_id
         FROM transactions t
         LEFT JOIN users s ON s.id = t.sender_user_id
         LEFT JOIN users r ON r.id = t.recipient_user_id
         LEFT JOIN user_devices d ON d.id = t.device_id
         LEFT JOIN plaid_items pi ON pi.id = t.plaid_item_id
        WHERE t.id = $1`,
      [id],
    );
    const t = rows[0];
    if (!t) throw notFound('TRANSACTION_NOT_FOUND');
    const { rows: legs } = await this.readDb.query(
      `SELECT le.id, le.ledger_account_id, la.account_type, la.user_id, le.direction, le.amount_cents, le.balance_after_cents,
              CASE WHEN le.direction = 'DEBIT' THEN le.balance_after_cents + le.amount_cents
                   ELSE le.balance_after_cents - le.amount_cents END AS balance_before_cents,
              le.created_at
         FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.ledger_account_id
        WHERE le.transaction_id = $1
        ORDER BY le.direction`,
      [id],
    );
    const { rows: related } = await this.readDb.query(
      `SELECT id, tx_type, status, amount_cents, created_at FROM transactions WHERE reverses_transaction_id = $1 OR id = $2`,
      [id, t.reverses_transaction_id],
    );
    const { rows: flags } = await this.readDb.query(`SELECT id, rule, status, created_at FROM compliance_flags WHERE transaction_id = $1`, [id]);
    const { rows: events } = await this.readDb.query(
      `SELECT action, actor_type, metadata, created_at FROM audit_logs WHERE entity_type = 'TRANSACTION' AND entity_id = $1 AND actor_type <> 'ADMIN' ORDER BY created_at`,
      [id],
    );
    await this.audit(actor, 'ADMIN_VIEW_TX', 'TRANSACTION', id);
    return {
      transaction: {
        id: t.id,
        idempotencyKey: t.idempotency_key,
        type: t.tx_type,
        status: t.status,
        amountCents: t.amount_cents,
        currency: t.currency,
        note: t.note,
        failureReason: t.failure_reason,
        createdAt: t.created_at,
        settledAt: t.settled_at,
        reversesTransactionId: t.reverses_transaction_id,
      },
      ledgerLegs: legs,
      ach: t.plaid_transfer_id
        ? { plaidTransferId: t.plaid_transfer_id, institutionName: t.institution_name, accountMask: t.account_mask, plaidItemId: t.plaid_item_external_id, settledAt: t.settled_at }
        : null,
      sender: t.sender_user_id
        ? { id: t.sender_user_id, phone: t.sender_phone, handle: t.sender_handle, name: t.sender_name, kycStatus: t.sender_kyc_status, tier: t.sender_tier }
        : null,
      recipient: t.recipient_user_id
        ? { id: t.recipient_user_id, phone: t.recipient_phone, handle: t.recipient_handle, name: t.recipient_name, kycStatus: t.recipient_kyc_status, tier: t.recipient_tier }
        : null,
      origin: {
        ipAddress: t.ip,
        deviceIdentifier: t.device_identifier,
        devicePlatform: t.device_platform,
        deviceLastAuthenticatedAt: t.device_last_auth,
        deviceKeyFingerprint: t.device_key_fingerprint,
      },
      related,
      flags,
      lifecycle: events,
    };
  }

  async searchUsers(actor: AdminActor, q: string) {
    const term = q.trim();
    const { rows } = await this.readDb.query(
      `SELECT u.id, u.phone_e164, u.handle, u.full_name, u.email, u.tier, u.kyc_status, u.created_at, la.cached_balance_cents AS balance_cents
         FROM users u LEFT JOIN ledger_accounts la ON la.user_id = u.id AND la.account_type = 'USER_WALLET'
        WHERE $1 = '' OR u.phone_e164 LIKE '%' || $1 || '%' OR u.handle ILIKE '%' || $1 || '%'
           OR u.email ILIKE '%' || $1 || '%' OR u.full_name ILIKE '%' || $1 || '%' OR u.id::text = $1
        ORDER BY u.created_at DESC
        LIMIT 100`,
      [term],
    );
    await this.audit(actor, 'ADMIN_SEARCH_USER', 'USER', '*', { q: term, resultCount: rows.length });
    return rows;
  }

  async userDetail(actor: AdminActor, id: string) {
    const { rows } = await this.readDb.query(`SELECT * FROM users WHERE id = $1`, [id]);
    if (!rows[0]) throw notFound('USER_NOT_FOUND');
    const [wallet, devices, banks, flags, txs] = await Promise.all([
      this.readDb.query(`SELECT id, cached_balance_cents, currency, created_at FROM ledger_accounts WHERE user_id = $1 AND account_type = 'USER_WALLET'`, [id]),
      this.readDb.query(`SELECT id, device_identifier, platform, is_active, last_authenticated_at, created_at FROM user_devices WHERE user_id = $1 ORDER BY created_at DESC`, [id]),
      this.readDb.query(`SELECT id, institution_name, account_mask, status, created_at FROM plaid_items WHERE user_id = $1 ORDER BY created_at DESC`, [id]),
      this.readDb.query(`SELECT id, rule, status, transaction_id, metadata, created_at FROM compliance_flags WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [id]),
      this.readDb.query(`SELECT id, tx_type, status, amount_cents, created_at FROM transactions WHERE sender_user_id = $1 OR recipient_user_id = $1 ORDER BY created_at DESC LIMIT 50`, [id]),
    ]);
    await this.audit(actor, 'ADMIN_VIEW_USER', 'USER', id);
    return { user: rows[0], wallet: wallet.rows[0] ?? null, devices: devices.rows, bankAccounts: banks.rows, flags: flags.rows, recentTransactions: txs.rows };
  }

  /** COMPLIANCE_OPS: freeze blocks all money movement and kills live sessions. */
  async freezeUser(actor: AdminActor, id: string, reason: string) {
    await this.db.transaction(async (c) => {
      const { rows } = await c.query(`SELECT tier FROM users WHERE id = $1 FOR UPDATE`, [id]);
      if (!rows[0]) throw notFound('USER_NOT_FOUND');
      if (rows[0].tier === 'SUSPENDED') throw conflict('ALREADY_FROZEN');
      await c.query(`UPDATE users SET tier = 'SUSPENDED' WHERE id = $1`, [id]);
      await writeAudit(c, { actorType: 'ADMIN', actorId: actor.adminId, action: 'ADMIN_FREEZE_USER', entityType: 'USER', entityId: id, ipAddress: actor.ip, userAgent: actor.userAgent, metadata: { reason, previousTier: rows[0].tier } });
    });
    const killed = await this.sessions.destroyAllForUser(id);
    return { frozen: true, sessionsRevoked: killed };
  }

  async unfreezeUser(actor: AdminActor, id: string, reason: string) {
    return this.db.transaction(async (c) => {
      const { rows } = await c.query(`SELECT tier, kyc_status FROM users WHERE id = $1 FOR UPDATE`, [id]);
      if (!rows[0]) throw notFound('USER_NOT_FOUND');
      if (rows[0].tier !== 'SUSPENDED') throw conflict('NOT_FROZEN');
      const tier = rows[0].kyc_status === 'APPROVED' ? 'TIER_1_VERIFIED' : 'TIER_0_UNVERIFIED';
      await c.query(`UPDATE users SET tier = $2 WHERE id = $1`, [id, tier]);
      await writeAudit(c, { actorType: 'ADMIN', actorId: actor.adminId, action: 'ADMIN_UNFREEZE_USER', entityType: 'USER', entityId: id, ipAddress: actor.ip, userAgent: actor.userAgent, metadata: { reason, newTier: tier } });
      return { frozen: false, tier };
    });
  }

  /** COMPLIANCE_OPS: decide Plaid IDV results that came back `pending_review`. */
  async reviewKyc(actor: AdminActor, id: string, decision: 'APPROVED' | 'REJECTED', reason: string) {
    return this.db.transaction(async (c) => {
      const { rows } = await c.query(`SELECT kyc_status, tier FROM users WHERE id = $1 FOR UPDATE`, [id]);
      if (!rows[0]) throw notFound('USER_NOT_FOUND');
      if (rows[0].kyc_status !== 'NEEDS_REVIEW') throw conflict('KYC_NOT_IN_REVIEW', `KYC status is ${rows[0].kyc_status}`);
      await c.query(
        `UPDATE users SET kyc_status = $2::kyc_status_enum,
           tier = CASE WHEN $2::kyc_status_enum = 'APPROVED' AND tier <> 'SUSPENDED' THEN 'TIER_1_VERIFIED'::user_tier_enum ELSE tier END
         WHERE id = $1`,
        [id, decision],
      );
      if (decision === 'APPROVED') await this.ledger.provisionWallet(id, c);
      await writeAudit(c, { actorType: 'ADMIN', actorId: actor.adminId, action: `ADMIN_KYC_${decision}`, entityType: 'USER', entityId: id, ipAddress: actor.ip, userAgent: actor.userAgent, metadata: { reason } });
      return { kycStatus: decision };
    });
  }

  /** Ledger Reconciliation Widget (spec §5): sum(DEBITS) = sum(CREDITS), and cached balances match the entries. */
  async reconciliation() {
    const totals = await this.readDb.query(`
      SELECT COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'DEBIT'), 0) AS total_debits,
             COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'CREDIT'), 0) AS total_credits,
             COUNT(*) AS entry_count
        FROM ledger_entries`);
    const unbalanced = await this.readDb.query(`
      SELECT transaction_id, SUM(CASE WHEN direction = 'DEBIT' THEN amount_cents ELSE -amount_cents END) AS imbalance
        FROM ledger_entries GROUP BY transaction_id
      HAVING SUM(CASE WHEN direction = 'DEBIT' THEN amount_cents ELSE -amount_cents END) <> 0
       LIMIT 50`);
    const drift = await this.readDb.query(`
      SELECT la.id, la.account_type, la.user_id, la.cached_balance_cents,
             COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount_cents ELSE -le.amount_cents END), 0) AS ledger_balance_cents
        FROM ledger_accounts la LEFT JOIN ledger_entries le ON le.ledger_account_id = la.id
       GROUP BY la.id
      HAVING la.cached_balance_cents <> COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount_cents ELSE -le.amount_cents END), 0)
       LIMIT 50`);
    const net = await this.readDb.query(`SELECT COALESCE(SUM(cached_balance_cents), 0) AS net FROM ledger_accounts`);
    const balances = await this.readDb.query(`SELECT account_type, COALESCE(SUM(cached_balance_cents), 0) AS total FROM ledger_accounts GROUP BY account_type`);
    const t = totals.rows[0];
    const discrepancy = BigInt(t.total_debits) - BigInt(t.total_credits);
    return {
      ok: discrepancy === 0n && unbalanced.rows.length === 0 && drift.rows.length === 0 && BigInt(net.rows[0].net) === 0n,
      totalDebitsCents: t.total_debits,
      totalCreditsCents: t.total_credits,
      discrepancyCents: discrepancy.toString(),
      entryCount: Number(t.entry_count),
      netCachedBalanceCents: net.rows[0].net,
      balancesByAccountType: Object.fromEntries(balances.rows.map((r) => [r.account_type, r.total])),
      unbalancedTransactions: unbalanced.rows,
      cachedBalanceDrift: drift.rows,
      checkedAt: new Date().toISOString(),
    };
  }

  async listFlags(status?: string) {
    const { rows } = await this.readDb.query(
      `SELECT f.*, u.phone_e164, u.handle, u.full_name, t.amount_cents AS tx_amount_cents, t.tx_type
         FROM compliance_flags f
         JOIN users u ON u.id = f.user_id
         LEFT JOIN transactions t ON t.id = f.transaction_id
        WHERE ($1::flag_status_enum IS NULL OR f.status = $1::flag_status_enum)
        ORDER BY f.created_at DESC LIMIT 200`,
      [status ?? null],
    );
    return rows;
  }

  async resolveFlag(actor: AdminActor, id: string, status: 'CLEARED' | 'ESCALATED', note: string) {
    const { rows } = await this.db.query(
      `UPDATE compliance_flags SET status = $2, reviewed_by = $3, reviewed_at = NOW(),
              metadata = metadata || jsonb_build_object('reviewNote', $4::text)
        WHERE id = $1 AND status = 'OPEN' RETURNING *`,
      [id, status, actor.adminId, note],
    );
    if (!rows[0]) throw notFound('OPEN_FLAG_NOT_FOUND');
    await this.audit(actor, `ADMIN_FLAG_${status}`, 'COMPLIANCE_FLAG', id, { note });
    return rows[0];
  }

  async auditLogs(actor: AdminActor, f: { entityType?: string; entityId?: string; actorId?: string; action?: string; page: number }) {
    const params: unknown[] = [];
    const where: string[] = [];
    for (const [col, val] of [
      ['entity_type', f.entityType],
      ['entity_id', f.entityId],
      ['actor_id::text', f.actorId],
      ['action', f.action],
    ] as const) {
      if (val) {
        params.push(val);
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(f.page * PAGE_SIZE);
    const { rows } = await this.readDb.query(
      `SELECT id, actor_id, actor_type, action, entity_type, entity_id, host(ip_address) AS ip_address, user_agent, metadata, created_at
         FROM audit_logs ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY id DESC LIMIT ${PAGE_SIZE} OFFSET $${params.length}`,
      params,
    );
    await this.audit(actor, 'ADMIN_VIEW_AUDIT_LOG', 'AUDIT_LOG', '*', { filters: f });
    return { items: rows, page: f.page, pageSize: PAGE_SIZE };
  }

  /**
   * Compliance export (spec §5): filter by date range, type, KYC tier, or minimum amount (velocity threshold).
   * The body is signed with HMAC-SHA256 so recipients can prove it wasn't altered after export.
   */
  async exportTransactions(
    actor: AdminActor,
    f: { from: Date; to: Date; txType?: string; tier?: string; minAmountCents?: number; format: 'csv' | 'json' },
  ) {
    const params: unknown[] = [f.from, f.to];
    const where = ['t.created_at >= $1', 't.created_at <= $2'];
    if (f.txType) {
      params.push(f.txType);
      where.push(`t.tx_type = $${params.length}`);
    }
    if (f.tier) {
      params.push(f.tier);
      where.push(`(s.tier = $${params.length} OR r.tier = $${params.length})`);
    }
    if (f.minAmountCents !== undefined) {
      params.push(f.minAmountCents);
      where.push(`t.amount_cents >= $${params.length}`);
    }
    const { rows } = await this.readDb.query(
      `SELECT t.id, t.created_at, t.settled_at, t.tx_type, t.status, t.amount_cents, t.currency, t.idempotency_key,
              t.plaid_transfer_id, host(t.ip_address) AS ip_address,
              t.sender_user_id, s.phone_e164 AS sender_phone, s.kyc_status AS sender_kyc_status, s.tier AS sender_tier,
              t.recipient_user_id, r.phone_e164 AS recipient_phone, r.kyc_status AS recipient_kyc_status, r.tier AS recipient_tier
         FROM transactions t
         LEFT JOIN users s ON s.id = t.sender_user_id
         LEFT JOIN users r ON r.id = t.recipient_user_id
        WHERE ${where.join(' AND ')}
        ORDER BY t.created_at ASC
        LIMIT 100000`,
      params,
    );
    const body = f.format === 'json' ? JSON.stringify(rows, null, 2) : toCsv(rows);
    const signature = crypto.createHmac('sha256', this.exportSigningKey).update(body).digest('hex');
    await this.audit(actor, 'ADMIN_EXPORT_TRANSACTIONS', 'TRANSACTION', '*', {
      filters: { ...f, from: f.from.toISOString(), to: f.to.toISOString() },
      rowCount: rows.length,
      sha256: crypto.createHash('sha256').update(body).digest('hex'),
    });
    return { body, signature, rowCount: rows.length, contentType: f.format === 'json' ? 'application/json' : 'text/csv' };
  }
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = v instanceof Date ? v.toISOString() : String(v);
    // Neutralize spreadsheet formula injection, then quote.
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n';
}
