import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { PlaidGateway } from './plaidGateway';
import { unauthorized } from '../lib/errors';

const MAX_AGE_SECONDS = 5 * 60;

/**
 * Validates the `Plaid-Verification` JWT on incoming webhooks (spec §6):
 *  1. header alg must be ES256 and carry a `kid`
 *  2. signature verifies against the JWK from /webhook_verification_key/get (cached by kid)
 *  3. `iat` is no older than 5 minutes (replay protection)
 *  4. `request_body_sha256` equals SHA-256 of the exact raw body bytes
 */
export class PlaidWebhookVerifier {
  private readonly keyCache = new Map<string, crypto.KeyObject>();
  constructor(private readonly plaid: PlaidGateway) {}

  async verify(token: string | undefined, rawBody: Buffer): Promise<void> {
    if (!token) throw unauthorized('WEBHOOK_SIGNATURE_MISSING');
    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || decoded.header.alg !== 'ES256' || !decoded.header.kid) throw unauthorized('WEBHOOK_SIGNATURE_INVALID');

    const key = await this.getKey(decoded.header.kid);
    let claims: { iat?: number; request_body_sha256?: string };
    try {
      claims = jwt.verify(token, key, { algorithms: ['ES256'], ignoreExpiration: true }) as typeof claims;
    } catch {
      throw unauthorized('WEBHOOK_SIGNATURE_INVALID');
    }
    if (!claims.iat || Date.now() / 1000 - claims.iat > MAX_AGE_SECONDS) throw unauthorized('WEBHOOK_STALE');

    const bodyHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    const expected = Buffer.from(claims.request_body_sha256 ?? '', 'utf8');
    const actual = Buffer.from(bodyHash, 'utf8');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) throw unauthorized('WEBHOOK_BODY_MISMATCH');
  }

  private async getKey(kid: string): Promise<crypto.KeyObject> {
    const cached = this.keyCache.get(kid);
    if (cached) return cached;
    const jwk = await this.plaid.getWebhookVerificationKey(kid);
    if (jwk.expired_at) throw unauthorized('WEBHOOK_KEY_EXPIRED');
    const { expired_at: _ignored, ...rest } = jwk as Record<string, unknown>;
    const key = crypto.createPublicKey({ key: rest as never, format: 'jwk' });
    this.keyCache.set(kid, key);
    return key;
  }
}
