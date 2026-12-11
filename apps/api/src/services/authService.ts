import type { Db } from '../lib/db';
import { isUniqueViolation } from '../lib/db';
import { conflict, unauthorized } from '../lib/errors';
import { writeAudit } from './auditService';
import { BiometricChallengeStore, normalizePublicKey, verifySignature } from './biometricService';
import type { OtpService } from './otpService';
import type { RateLimiter } from './rateLimiter';
import type { SessionService } from './sessionService';

export interface ClientInfo {
  ip?: string | null;
  userAgent?: string | null;
}

export function publicUser(u: any) {
  return {
    id: u.id,
    phoneE164: u.phone_e164,
    handle: u.handle,
    fullName: u.full_name,
    email: u.email,
    tier: u.tier,
    kycStatus: u.kyc_status,
    createdAt: u.created_at,
  };
}

/** Onboarding steps 1-3 and biometric re-login (spec §1, §4B). */
export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly otp: OtpService,
    private readonly sessions: SessionService,
    private readonly challenges: BiometricChallengeStore,
    private readonly rateLimiter: RateLimiter,
  ) {}

  requestOtp(phoneE164: string, client: ClientInfo) {
    return this.otp.request(phoneE164, client.ip ?? undefined);
  }

  /**
   * Step 2: verify the OTP; create the user on first sign-up (TIER_0_UNVERIFIED / NOT_STARTED) and start a session.
   * The app must then enroll biometrics on this device (step 3) before the user can unlock with FaceID later.
   */
  async verifyOtp(p: { phoneE164: string; code: string; deviceId: string }, client: ClientInfo) {
    await this.otp.verify(p.phoneE164, p.code);

    const { user, isNew } = await this.db.transaction(async (c) => {
      const ins = await c.query(
        `INSERT INTO users (phone_e164) VALUES ($1) ON CONFLICT (phone_e164) DO NOTHING RETURNING *`,
        [p.phoneE164],
      );
      const isNew = !!ins.rows[0];
      const user = ins.rows[0] ?? (await c.query(`SELECT * FROM users WHERE phone_e164 = $1`, [p.phoneE164])).rows[0];
      await writeAudit(c, {
        actorType: 'USER',
        actorId: user.id,
        action: isNew ? 'USER_REGISTERED' : 'OTP_VERIFIED',
        entityType: 'USER',
        entityId: user.id,
        ipAddress: client.ip,
        userAgent: client.userAgent,
        metadata: { deviceId: p.deviceId },
      });
      return { user, isNew };
    });
    if (user.tier === 'SUSPENDED') throw unauthorized('ACCOUNT_SUSPENDED', 'This account is frozen. Contact support.');

    const { rows: devices } = await this.db.query(
      `SELECT 1 FROM user_devices WHERE user_id = $1 AND device_identifier = $2 AND is_active`,
      [user.id, p.deviceId],
    );
    const session = await this.sessions.create(user.id, p.deviceId);
    return { ...session, isNewUser: isNew, biometricEnrollmentRequired: devices.length === 0, user: publicUser(user) };
  }

  /** Step 3: register the hardware-backed public key for this device. Requires the session from verifyOtp. */
  async enrollBiometrics(userId: string, sessionDeviceId: string, p: { deviceId: string; platform: 'IOS' | 'ANDROID'; publicKey: string }, client: ClientInfo) {
    if (p.deviceId !== sessionDeviceId) throw unauthorized('DEVICE_MISMATCH', 'Enroll from the device that verified the OTP');
    const pem = normalizePublicKey(p.publicKey);
    try {
      const { rows } = await this.db.query(
        `INSERT INTO user_devices (user_id, device_identifier, platform, biometric_public_key, is_active)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (user_id, device_identifier) DO UPDATE
           SET biometric_public_key = EXCLUDED.biometric_public_key, platform = EXCLUDED.platform, is_active = TRUE
         RETURNING id, platform, created_at`,
        [userId, p.deviceId, p.platform, pem],
      );
      await writeAudit(this.db, {
        actorType: 'USER',
        actorId: userId,
        action: 'BIOMETRIC_ENROLLED',
        entityType: 'USER_DEVICE',
        entityId: rows[0].id,
        ipAddress: client.ip,
        userAgent: client.userAgent,
        metadata: { platform: p.platform, deviceId: p.deviceId },
      });
      return { deviceRecordId: rows[0].id, platform: rows[0].platform };
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('DEVICE_ALREADY_ENROLLED');
      throw err;
    }
  }

  /** Always returns a challenge (even for unknown phones) so the endpoint can't be used to enumerate users. */
  async issueChallenge(p: { phoneE164: string; deviceId: string }, client: ClientInfo) {
    await this.rateLimiter.consume(`bio:challenge:${p.phoneE164}`, 10, 300);
    if (client.ip) await this.rateLimiter.consume(`bio:challenge:ip:${client.ip}`, 60, 300);
    return this.challenges.issue(p.phoneE164, p.deviceId);
  }

  async verifyBiometric(p: { phoneE164: string; deviceId: string; signature: string }, client: ClientInfo) {
    await this.rateLimiter.consume(`bio:verify:${p.phoneE164}`, 10, 300);
    const challenge = await this.challenges.consume(p.phoneE164, p.deviceId);
    if (!challenge) throw unauthorized('CHALLENGE_EXPIRED', 'Request a new challenge');

    const { rows } = await this.db.query(
      `SELECT u.id AS user_id, u.tier, d.id AS device_row_id, d.biometric_public_key
         FROM users u
         JOIN user_devices d ON d.user_id = u.id
        WHERE u.phone_e164 = $1 AND d.device_identifier = $2 AND d.is_active`,
      [p.phoneE164, p.deviceId],
    );
    const row = rows[0];
    if (!row || !verifySignature(row.biometric_public_key, challenge, p.signature)) {
      if (row) {
        await writeAudit(this.db, {
          actorType: 'USER',
          actorId: row.user_id,
          action: 'BIOMETRIC_LOGIN_FAILED',
          entityType: 'USER_DEVICE',
          entityId: row.device_row_id,
          ipAddress: client.ip,
          userAgent: client.userAgent,
        });
      }
      throw unauthorized('BIOMETRIC_VERIFICATION_FAILED');
    }
    if (row.tier === 'SUSPENDED') throw unauthorized('ACCOUNT_SUSPENDED', 'This account is frozen. Contact support.');

    await this.db.query(`UPDATE user_devices SET last_authenticated_at = NOW() WHERE id = $1`, [row.device_row_id]);
    await writeAudit(this.db, {
      actorType: 'USER',
      actorId: row.user_id,
      action: 'BIOMETRIC_LOGIN',
      entityType: 'USER_DEVICE',
      entityId: row.device_row_id,
      ipAddress: client.ip,
      userAgent: client.userAgent,
    });
    return this.sessions.create(row.user_id, p.deviceId);
  }

  logout(sessionId: string, userId: string) {
    return this.sessions.destroy(sessionId, userId);
  }
}
