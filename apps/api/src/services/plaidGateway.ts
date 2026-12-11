import crypto from 'node:crypto';
import {
  ACHClass,
  Configuration,
  CountryCode,
  PlaidApi,
  PlaidEnvironments,
  Products,
  TransferNetwork,
  TransferType,
} from 'plaid/legacy';
import type { Config } from '../config';

/**
 * The narrow slice of Plaid that PulseWallet uses. Everything in the app talks to this interface, so the
 * real SDK (LivePlaidGateway) and the in-memory fake (MockPlaidGateway, for tests and local dev) are
 * interchangeable.
 */
export type JwkWithExpiry = Record<string, unknown> & { expired_at?: number | null };

export type IdvStatus = 'active' | 'success' | 'failed' | 'expired' | 'canceled' | 'pending_review';

export interface IdentityVerification {
  id: string;
  clientUserId: string;
  status: IdvStatus | string;
  givenName?: string | null;
  familyName?: string | null;
  createdAt: string;
}

export interface TransferEventRecord {
  eventId: number;
  transferId: string;
  eventType: string; // pending | posted | settled | funds_available | failed | cancelled | returned | ...
  failureReason?: string | null;
}

export interface PlaidGateway {
  createIdvLinkToken(p: { userId: string; phoneE164: string; webhook: string }): Promise<string>;
  createFundingLinkToken(p: { userId: string; webhook: string }): Promise<string>;
  getIdentityVerification(id: string): Promise<IdentityVerification>;
  listIdentityVerifications(clientUserId: string): Promise<IdentityVerification[]>;
  exchangePublicToken(publicToken: string): Promise<{ accessToken: string; itemId: string }>;
  getAccountMask(accessToken: string, accountId: string): Promise<{ mask: string | null; institutionName: string | null }>;
  authorizeTransfer(p: {
    accessToken: string;
    accountId: string;
    direction: 'debit' | 'credit';
    amount: string;
    legalName: string;
    idempotencyKey: string;
  }): Promise<{ authorizationId: string; decision: string; rationale: string | null }>;
  createTransfer(p: {
    accessToken: string;
    accountId: string;
    authorizationId: string;
    description: string;
    idempotencyKey: string;
  }): Promise<{ transferId: string; status: string }>;
  syncTransferEvents(afterId: number): Promise<{ events: TransferEventRecord[]; hasMore: boolean }>;
  getWebhookVerificationKey(keyId: string): Promise<JwkWithExpiry>;
}

export class LivePlaidGateway implements PlaidGateway {
  private readonly client: PlaidApi;
  constructor(private readonly cfg: Config) {
    this.client = new PlaidApi(
      new Configuration({
        basePath: PlaidEnvironments[cfg.PLAID_ENV],
        baseOptions: { headers: { 'PLAID-CLIENT-ID': cfg.PLAID_CLIENT_ID!, 'PLAID-SECRET': cfg.PLAID_SECRET! } },
      }),
    );
  }

  async createIdvLinkToken({ userId, phoneE164, webhook }: { userId: string; phoneE164: string; webhook: string }) {
    const res = await this.client.linkTokenCreate({
      user: { client_user_id: userId, phone_number: phoneE164 },
      client_name: this.cfg.PLAID_CLIENT_NAME,
      products: [Products.IdentityVerification],
      identity_verification: { template_id: this.cfg.PLAID_IDV_TEMPLATE_ID! },
      country_codes: [CountryCode.Us],
      language: 'en',
      webhook,
    });
    return res.data.link_token;
  }

  async createFundingLinkToken({ userId, webhook }: { userId: string; webhook: string }) {
    const res = await this.client.linkTokenCreate({
      user: { client_user_id: userId },
      client_name: this.cfg.PLAID_CLIENT_NAME,
      products: [Products.Auth, Products.Transfer],
      country_codes: [CountryCode.Us],
      language: 'en',
      webhook,
    });
    return res.data.link_token;
  }

  private mapIdv(d: {
    id: string;
    client_user_id: string;
    status: string;
    created_at: string;
    user?: { name?: { given_name?: string; family_name?: string } | null } | null;
  }): IdentityVerification {
    return {
      id: d.id,
      clientUserId: d.client_user_id,
      status: d.status,
      givenName: d.user?.name?.given_name ?? null,
      familyName: d.user?.name?.family_name ?? null,
      createdAt: d.created_at,
    };
  }

  async getIdentityVerification(id: string) {
    const res = await this.client.identityVerificationGet({ identity_verification_id: id });
    return this.mapIdv(res.data as never);
  }

  async listIdentityVerifications(clientUserId: string) {
    const res = await this.client.identityVerificationList({ template_id: this.cfg.PLAID_IDV_TEMPLATE_ID!, client_user_id: clientUserId });
    return res.data.identity_verifications.map((d) => this.mapIdv(d as never));
  }

  async exchangePublicToken(publicToken: string) {
    const res = await this.client.itemPublicTokenExchange({ public_token: publicToken });
    return { accessToken: res.data.access_token, itemId: res.data.item_id };
  }

  async getAccountMask(accessToken: string, accountId: string) {
    const res = await this.client.accountsGet({ access_token: accessToken, options: { account_ids: [accountId] } });
    const acct = res.data.accounts.find((a) => a.account_id === accountId);
    return { mask: acct?.mask ?? null, institutionName: res.data.item.institution_name ?? null };
  }

  async authorizeTransfer(p: Parameters<PlaidGateway['authorizeTransfer']>[0]) {
    const res = await this.client.transferAuthorizationCreate({
      access_token: p.accessToken,
      account_id: p.accountId,
      type: p.direction === 'debit' ? TransferType.Debit : TransferType.Credit,
      network: TransferNetwork.Ach,
      amount: p.amount,
      ach_class: ACHClass.Web,
      user: { legal_name: p.legalName },
      idempotency_key: p.idempotencyKey.slice(0, 50),
    });
    const a = res.data.authorization;
    return { authorizationId: a.id, decision: a.decision, rationale: a.decision_rationale?.description ?? null };
  }

  async createTransfer(p: Parameters<PlaidGateway['createTransfer']>[0]) {
    const res = await this.client.transferCreate({
      access_token: p.accessToken,
      account_id: p.accountId,
      authorization_id: p.authorizationId,
      description: p.description.slice(0, 15),
      idempotency_key: p.idempotencyKey.slice(0, 50),
    });
    return { transferId: res.data.transfer.id, status: res.data.transfer.status };
  }

  async syncTransferEvents(afterId: number) {
    const res = await this.client.transferEventSync({ after_id: afterId, count: 25 });
    const events = res.data.transfer_events.map((e) => ({
      eventId: e.event_id,
      transferId: e.transfer_id,
      eventType: e.event_type,
      failureReason: e.failure_reason?.description ?? null,
    }));
    return { events, hasMore: res.data.has_more ?? false };
  }

  async getWebhookVerificationKey(keyId: string) {
    const res = await this.client.webhookVerificationKeyGet({ key_id: keyId });
    return res.data.key as unknown as JwkWithExpiry;
  }
}

/**
 * In-memory Plaid used by the test suite and by `PLAID_MODE=mock` local development.
 * IDV sessions complete with `defaultIdvOutcome`; transfer events are queued with `emitTransferEvent`.
 */
export class MockPlaidGateway implements PlaidGateway {
  defaultIdvOutcome: IdvStatus = 'success';
  readonly idvs = new Map<string, IdentityVerification>();
  readonly items = new Map<string, { itemId: string; accounts: string[] }>();
  readonly transfers = new Map<string, { accountId: string; amount: string; direction: 'debit' | 'credit'; status: string }>();
  readonly events: TransferEventRecord[] = [];
  private nextEventId = 1;
  /** When set, authorizeTransfer returns this decision instead of `approved`. */
  nextAuthorizationDecision: { decision: string; rationale: string | null } | null = null;
  /** Webhook signing key pair so tests can exercise real JWT verification. */
  readonly webhookKeyId = 'mock-key-1';
  readonly webhookKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

  async createIdvLinkToken({ userId }: { userId: string }) {
    return `link-sandbox-idv-${userId}`;
  }
  async createFundingLinkToken({ userId }: { userId: string }) {
    return `link-sandbox-funding-${userId}`;
  }

  /** Simulates the user finishing the Plaid IDV flow. Returns the IDV id a webhook would reference. */
  completeIdv(clientUserId: string, status: IdvStatus = this.defaultIdvOutcome, name = { given: 'Alex', family: 'Rivera' }) {
    const id = `idv_${crypto.randomBytes(6).toString('hex')}`;
    this.idvs.set(id, { id, clientUserId, status, givenName: name.given, familyName: name.family, createdAt: new Date().toISOString() });
    return id;
  }

  async getIdentityVerification(id: string) {
    const idv = this.idvs.get(id);
    if (!idv) throw new Error(`Unknown IDV ${id}`);
    return idv;
  }
  async listIdentityVerifications(clientUserId: string) {
    const list = [...this.idvs.values()].filter((v) => v.clientUserId === clientUserId);
    if (list.length === 0) {
      // In mock mode, a finished Link session is equivalent to an IDV with the default outcome.
      this.completeIdv(clientUserId);
      return [...this.idvs.values()].filter((v) => v.clientUserId === clientUserId);
    }
    return list;
  }

  async exchangePublicToken(publicToken: string) {
    const itemId = `item_${crypto.createHash('sha256').update(publicToken).digest('hex').slice(0, 12)}`;
    const accessToken = `access-sandbox-${itemId}`;
    this.items.set(accessToken, { itemId, accounts: [] });
    return { accessToken, itemId };
  }
  async getAccountMask(_accessToken: string, accountId: string) {
    return { mask: accountId.slice(-4).padStart(4, '0'), institutionName: 'First Platypus Bank' };
  }

  async authorizeTransfer(p: Parameters<PlaidGateway['authorizeTransfer']>[0]) {
    const d = this.nextAuthorizationDecision ?? { decision: 'approved', rationale: null };
    this.nextAuthorizationDecision = null;
    return { authorizationId: `auth_${crypto.randomBytes(6).toString('hex')}`, ...d };
  }
  async createTransfer(p: Parameters<PlaidGateway['createTransfer']>[0]) {
    const transferId = `transfer_${crypto.randomBytes(8).toString('hex')}`;
    this.transfers.set(transferId, { accountId: p.accountId, amount: '0', direction: 'debit', status: 'pending' });
    this.emitTransferEvent(transferId, 'pending');
    return { transferId, status: 'pending' };
  }
  emitTransferEvent(transferId: string, eventType: string, failureReason: string | null = null) {
    this.events.push({ eventId: this.nextEventId++, transferId, eventType, failureReason });
    const t = this.transfers.get(transferId);
    if (t) t.status = eventType;
  }
  async syncTransferEvents(afterId: number) {
    const events = this.events.filter((e) => e.eventId > afterId).slice(0, 25);
    const last = events[events.length - 1];
    return { events, hasMore: !!last && this.events.some((e) => e.eventId > last.eventId) };
  }
  async getWebhookVerificationKey(keyId: string) {
    if (keyId !== this.webhookKeyId) throw new Error('unknown key');
    return { ...this.webhookKeys.publicKey.export({ format: 'jwk' }), kid: keyId, alg: 'ES256', expired_at: null };
  }
}

export function createPlaidGateway(cfg: Config): PlaidGateway {
  return cfg.PLAID_MODE === 'live' ? new LivePlaidGateway(cfg) : new MockPlaidGateway();
}
