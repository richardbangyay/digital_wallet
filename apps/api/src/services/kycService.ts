import type { Db } from '../lib/db';
import { forbidden, notFound } from '../lib/errors';
import type { LedgerService } from './ledgerService';
import type { IdentityVerification, PlaidGateway } from './plaidGateway';
import { writeAudit } from './auditService';

export type KycStatus = 'NOT_STARTED' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'NEEDS_REVIEW';

/** Plaid IDV status -> our kyc_status (spec §3B). Anything unknown means "still in progress". */
const STATUS_MAP: Record<string, KycStatus> = {
  success: 'APPROVED',
  failed: 'REJECTED',
  pending_review: 'NEEDS_REVIEW',
};

export function mapIdvStatus(status: string): KycStatus {
  return STATUS_MAP[status] ?? 'PENDING';
}

/**
 * Onboarding step 5 (spec §1): the "Add Cash" KYC gate, the IDV webhook unlock, and the bank-link token.
 */
export class KycService {
  constructor(
    private readonly db: Db,
    private readonly plaid: PlaidGateway,
    private readonly ledger: LedgerService,
    private readonly apiBaseUrl: string,
  ) {}

  private get webhookUrl() {
    return `${this.apiBaseUrl}/webhooks/plaid`;
  }

  /** Step A / Step C: IDV link token until KYC is APPROVED, then a bank-link (auth + transfer) token. */
  async createCashInLinkToken(userId: string): Promise<{ flow: 'KYC_REQUIRED' | 'FUND_WALLET'; link_token: string }> {
    const { rows } = await this.db.query(`SELECT id, phone_e164, kyc_status, tier FROM users WHERE id = $1`, [userId]);
    const user = rows[0];
    if (!user) throw notFound('USER_NOT_FOUND');
    if (user.tier === 'SUSPENDED') throw forbidden('ACCOUNT_SUSPENDED');
    if (user.kyc_status === 'REJECTED') throw forbidden('KYC_REJECTED', 'Identity verification was not successful. Contact support.');
    if (user.kyc_status === 'NEEDS_REVIEW') throw forbidden('KYC_IN_REVIEW', 'Your identity verification is being reviewed.');

    if (user.kyc_status !== 'APPROVED') {
      const link_token = await this.plaid.createIdvLinkToken({ userId: user.id, phoneE164: user.phone_e164, webhook: this.webhookUrl });
      if (user.kyc_status === 'NOT_STARTED') {
        await this.db.query(`UPDATE users SET kyc_status = 'PENDING' WHERE id = $1 AND kyc_status = 'NOT_STARTED'`, [user.id]);
      }
      return { flow: 'KYC_REQUIRED', link_token };
    }
    const link_token = await this.plaid.createFundingLinkToken({ userId: user.id, webhook: this.webhookUrl });
    return { flow: 'FUND_WALLET', link_token };
  }

  /** Step B: IDENTITY_VERIFICATION / STATUS_UPDATED webhook. Re-fetches from Plaid; never trusts the webhook body. */
  async handleIdvStatusUpdated(identityVerificationId: string): Promise<KycStatus> {
    const idv = await this.plaid.getIdentityVerification(identityVerificationId);
    return this.applyIdv(idv, 'WEBHOOK');
  }

  /** Client-triggered sync after Link finishes (covers a delayed webhook). */
  async syncLatest(userId: string): Promise<{ kycStatus: KycStatus; tier: string }> {
    const list = await this.plaid.listIdentityVerifications(userId);
    const latest = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (latest) await this.applyIdv(latest, 'USER');
    const { rows } = await this.db.query(`SELECT kyc_status, tier FROM users WHERE id = $1`, [userId]);
    return { kycStatus: rows[0].kyc_status, tier: rows[0].tier };
  }

  private async applyIdv(idv: IdentityVerification, actor: 'WEBHOOK' | 'USER'): Promise<KycStatus> {
    const newStatus = mapIdvStatus(idv.status);
    const fullName = `${idv.givenName ?? ''} ${idv.familyName ?? ''}`.trim() || null;
    await this.db.transaction(async (client) => {
      const { rows } = await client.query(`SELECT id, kyc_status, tier FROM users WHERE id = $1 FOR UPDATE`, [idv.clientUserId]);
      const user = rows[0];
      if (!user) throw notFound('USER_NOT_FOUND');
      // A decision already made (approved, or rejected/reviewed by compliance) is never downgraded by a stale event.
      if (user.kyc_status === 'APPROVED' || (user.kyc_status === 'REJECTED' && newStatus !== 'APPROVED')) return;
      if (user.kyc_status === newStatus) return;

      await client.query(
        `UPDATE users
            SET kyc_status = $1::kyc_status_enum,
                tier = CASE WHEN $1::kyc_status_enum = 'APPROVED' AND tier <> 'SUSPENDED' THEN 'TIER_1_VERIFIED'::user_tier_enum ELSE tier END,
                full_name = COALESCE($2, full_name),
                plaid_idv_session_id = $3
          WHERE id = $4`,
        [newStatus, fullName, idv.id, user.id],
      );
      if (newStatus === 'APPROVED') await this.ledger.provisionWallet(user.id, client);
      await writeAudit(client, {
        actorType: actor,
        actorId: actor === 'USER' ? user.id : null,
        action: newStatus === 'APPROVED' ? 'PLAID_KYC_APPROVED' : 'PLAID_KYC_STATUS_UPDATED',
        entityType: 'USER',
        entityId: user.id,
        metadata: { plaidStatus: idv.status, idvId: idv.id, from: user.kyc_status, to: newStatus },
      });
    });
    return newStatus;
  }
}
