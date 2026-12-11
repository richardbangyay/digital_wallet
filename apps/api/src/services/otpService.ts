import crypto from 'node:crypto';
import type { Db } from '../lib/db';
import { AppError, unauthorized } from '../lib/errors';
import type { SmsSender } from './smsSender';
import type { RateLimiter } from './rateLimiter';

/** Verifies a code with an external provider (Twilio Verify). */
export interface OtpDelegate {
  start(phoneE164: string): Promise<void>;
  check(phoneE164: string, code: string): Promise<boolean>;
}

export class TwilioVerifyDelegate implements OtpDelegate {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly client: any, private readonly serviceSid: string) {}
  async start(to: string) {
    await this.client.verify.v2.services(this.serviceSid).verifications.create({ to, channel: 'sms' });
  }
  async check(to: string, code: string) {
    const res = await this.client.verify.v2.services(this.serviceSid).verificationChecks.create({ to, code });
    return res.status === 'approved';
  }
}

export interface OtpOptions {
  pepper: string;
  ttlSeconds: number;
  maxAttempts: number;
  appName: string;
  ipLimitPerHour: number;
}

/** Marker stored in otp_hash when the code itself lives at Twilio Verify. */
const DELEGATED_HASH = 'delegated:twilio-verify';

/**
 * Onboarding step 1-2 (spec §1): 6-digit SMS OTP, 5-minute TTL, max 3 attempts, hashed at rest.
 * We always keep a row in otp_verifications (even when Twilio Verify owns the code) so expiry,
 * attempt counting and audit stay in our database.
 */
export class OtpService {
  constructor(
    private readonly db: Db,
    private readonly rateLimiter: RateLimiter,
    private readonly opts: OtpOptions,
    private readonly sms: SmsSender | null,
    private readonly delegate: OtpDelegate | null = null,
  ) {
    if (!sms && !delegate) throw new Error('OtpService needs an SMS sender or a delegate');
  }

  hash(phoneE164: string, code: string): string {
    return crypto.createHmac('sha256', this.opts.pepper).update(`${phoneE164}:${code}`).digest('hex');
  }

  async request(phoneE164: string, ip: string | undefined): Promise<{ expiresInSeconds: number }> {
    await this.rateLimiter.consume(`otp:phone:${phoneE164}`, 3, 600, 'OTP_RATE_LIMITED');
    if (ip) await this.rateLimiter.consume(`otp:ip:${ip}`, this.opts.ipLimitPerHour, 3600, 'OTP_RATE_LIMITED');

    let otpHash = DELEGATED_HASH;
    let code: string | null = null;
    if (!this.delegate) {
      code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
      otpHash = this.hash(phoneE164, code);
    }

    await this.db.transaction(async (c) => {
      // Only one live code per phone: retire any earlier ones.
      await c.query(`UPDATE otp_verifications SET consumed_at = NOW() WHERE phone_e164 = $1 AND consumed_at IS NULL`, [phoneE164]);
      await c.query(
        `INSERT INTO otp_verifications (phone_e164, otp_hash, expires_at) VALUES ($1, $2, NOW() + make_interval(secs => $3))`,
        [phoneE164, otpHash, this.opts.ttlSeconds],
      );
    });

    if (this.delegate) await this.delegate.start(phoneE164);
    else await this.sms!.send(phoneE164, `Your ${this.opts.appName} code is ${code}. It expires in ${Math.round(this.opts.ttlSeconds / 60)} minutes. Never share it.`);

    return { expiresInSeconds: this.opts.ttlSeconds };
  }

  /** Throws on failure; resolves when the code is correct (and consumes it). */
  async verify(phoneE164: string, code: string): Promise<void> {
    const outcome = await this.db.transaction(async (c) => {
      const { rows } = await c.query(
        `SELECT id, otp_hash, attempts, expires_at < NOW() AS expired
           FROM otp_verifications
          WHERE phone_e164 = $1 AND consumed_at IS NULL
          ORDER BY created_at DESC
          LIMIT 1
          FOR UPDATE`,
        [phoneE164],
      );
      const row = rows[0];
      if (!row || row.expired) return { kind: 'expired' as const };
      if (row.attempts >= this.opts.maxAttempts) return { kind: 'locked' as const };

      const attempts = row.attempts + 1;
      let ok: boolean;
      if (row.otp_hash === DELEGATED_HASH) {
        ok = this.delegate ? await this.delegate.check(phoneE164, code) : false;
      } else {
        const expected = Buffer.from(row.otp_hash, 'hex');
        const actual = Buffer.from(this.hash(phoneE164, code), 'hex');
        ok = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
      }

      if (ok) {
        await c.query(`UPDATE otp_verifications SET attempts = $2, consumed_at = NOW() WHERE id = $1`, [row.id, attempts]);
        return { kind: 'ok' as const };
      }
      // Burn the code once the last attempt is used.
      const burn = attempts >= this.opts.maxAttempts;
      await c.query(`UPDATE otp_verifications SET attempts = $2, consumed_at = CASE WHEN $3 THEN NOW() ELSE NULL END WHERE id = $1`, [
        row.id,
        attempts,
        burn,
      ]);
      return { kind: 'invalid' as const, remaining: this.opts.maxAttempts - attempts };
    });

    switch (outcome.kind) {
      case 'ok':
        return;
      case 'expired':
        throw unauthorized('OTP_EXPIRED', 'This code has expired. Request a new one.');
      case 'locked':
        throw new AppError(429, 'OTP_LOCKED', 'Too many incorrect attempts. Request a new code.');
      case 'invalid':
        throw new AppError(401, outcome.remaining > 0 ? 'OTP_INVALID' : 'OTP_LOCKED', 'Incorrect code.', {
          attemptsRemaining: outcome.remaining,
        });
    }
  }
}
