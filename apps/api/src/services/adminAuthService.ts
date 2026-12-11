import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Db } from '../lib/db';
import type { RedisClient } from '../lib/redis';
import { unauthorized } from '../lib/errors';
import type { EnvelopeCrypto } from './envelopeCrypto';
import type { RateLimiter } from './rateLimiter';
import { writeAudit } from './auditService';

export type AdminRole = 'AUDITOR' | 'COMPLIANCE_OPS' | 'SUPER_ADMIN';

// ------------------------------------------------------------------ password hashing (scrypt)

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

// ------------------------------------------------------------------ TOTP (RFC 6238, SHA-1, 6 digits, 30s)

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.replace(/=+$/, '').toUpperCase().replace(/\s/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totp(secretB32: string, timeMs = Date.now(), stepSeconds = 30): string {
  const counter = Math.floor(timeMs / 1000 / stepSeconds);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secretB32)).update(msg).digest();
  const offset = h[h.length - 1] & 0xf;
  const code = (h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, '0');
}

export function verifyTotp(secretB32: string, code: string, timeMs = Date.now()): boolean {
  // Accept one step of clock drift either way.
  return [-1, 0, 1].some((w) => {
    const expected = Buffer.from(totp(secretB32, timeMs + w * 30_000));
    const actual = Buffer.from(code.padStart(6, '0').slice(0, 6));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  });
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

// ------------------------------------------------------------------ admin sessions

export interface AdminClaims {
  sub: string;
  sid: string;
  role: AdminRole;
}

export class AdminAuthService {
  constructor(
    private readonly db: Db,
    private readonly redis: RedisClient,
    private readonly crypto: EnvelopeCrypto,
    private readonly rateLimiter: RateLimiter,
    private readonly jwtSecret: string,
    private readonly idleTimeoutSeconds: number,
    /** Dev-only hook: told which factor failed. Never wired up in production, and never sent to the client. */
    private readonly onLoginFailure?: (info: { email: string; reason: 'NO_SUCH_ADMIN' | 'ADMIN_DISABLED' | 'WRONG_PASSWORD' | 'WRONG_TOTP' }) => void,
    /** Dev-only fixed code accepted in place of the TOTP (ADMIN_DEV_FIXED_TOTP). config.ts refuses it in production. */
    private readonly devFixedTotp?: string,
  ) {}

  private totpMatches(secret: string, code: string): boolean {
    if (this.devFixedTotp) {
      const a = Buffer.from(code.padStart(6, '0').slice(0, 6));
      const b = Buffer.from(this.devFixedTotp);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
    return verifyTotp(secret, code);
  }

  async createAdmin(p: { email: string; password: string; role: AdminRole }) {
    const secret = generateTotpSecret();
    const { rows } = await this.db.query(
      `INSERT INTO admin_users (email, password_hash, role, encrypted_totp_secret) VALUES (lower($1), $2, $3, $4) RETURNING id, email, role`,
      [p.email, hashPassword(p.password), p.role, await this.crypto.encrypt(secret)],
    );
    const otpauthUrl = `otpauth://totp/PulseWallet%20Admin:${encodeURIComponent(rows[0].email)}?secret=${secret}&issuer=PulseWallet%20Admin`;
    return { admin: rows[0] as { id: string; email: string; role: AdminRole }, totpSecret: secret, otpauthUrl };
  }

  async login(p: { email: string; password: string; totpCode: string }, client: { ip?: string | null; userAgent?: string | null }) {
    await this.rateLimiter.consume(`admin-login:${p.email.toLowerCase()}`, 5, 900, 'LOGIN_RATE_LIMITED');
    const { rows } = await this.db.query(`SELECT * FROM admin_users WHERE email = lower($1)`, [p.email]);
    const admin = rows[0];
    // Always run scrypt so response time doesn't reveal whether the email exists.
    const passwordOk = verifyPassword(p.password, admin?.password_hash ?? hashPassword('dummy-password'));
    const totpOk = admin && passwordOk ? this.totpMatches(await this.crypto.decrypt(admin.encrypted_totp_secret), p.totpCode) : false;
    if (!admin || !admin.is_active || !passwordOk || !totpOk) {
      this.onLoginFailure?.({
        email: p.email.toLowerCase(),
        reason: !admin ? 'NO_SUCH_ADMIN' : !passwordOk ? 'WRONG_PASSWORD' : !totpOk ? 'WRONG_TOTP' : 'ADMIN_DISABLED',
      });
      await writeAudit(this.db, {
        actorType: 'ADMIN',
        actorId: admin?.id ?? null,
        action: 'ADMIN_LOGIN_FAILED',
        entityType: 'ADMIN_USER',
        entityId: admin?.id ?? p.email.toLowerCase(),
        ipAddress: client.ip,
        userAgent: client.userAgent,
      });
      throw unauthorized('INVALID_CREDENTIALS');
    }
    const sid = crypto.randomBytes(24).toString('base64url');
    await this.redis.set(`admin_session:${sid}`, admin.id, 'EX', this.idleTimeoutSeconds);
    await this.db.query(`UPDATE admin_users SET last_login_at = NOW() WHERE id = $1`, [admin.id]);
    await writeAudit(this.db, {
      actorType: 'ADMIN',
      actorId: admin.id,
      action: 'ADMIN_LOGIN',
      entityType: 'ADMIN_USER',
      entityId: admin.id,
      ipAddress: client.ip,
      userAgent: client.userAgent,
    });
    const token = jwt.sign({ sid, role: admin.role }, this.jwtSecret, { subject: admin.id, expiresIn: '12h', algorithm: 'HS256' });
    return { accessToken: token, admin: { id: admin.id, email: admin.email, role: admin.role as AdminRole }, idleTimeoutSeconds: this.idleTimeoutSeconds };
  }

  async authenticate(token: string): Promise<AdminClaims> {
    let claims: AdminClaims;
    try {
      claims = jwt.verify(token, this.jwtSecret, { algorithms: ['HS256'] }) as AdminClaims;
    } catch {
      throw unauthorized('INVALID_TOKEN');
    }
    const alive = await this.redis.expire(`admin_session:${claims.sid}`, this.idleTimeoutSeconds);
    if (alive !== 1) throw unauthorized('SESSION_EXPIRED');
    // Role is re-read from the DB so a demoted/disabled admin loses access immediately.
    const { rows } = await this.db.query(`SELECT role, is_active FROM admin_users WHERE id = $1`, [claims.sub]);
    if (!rows[0]?.is_active) throw unauthorized('ADMIN_DISABLED');
    return { ...claims, role: rows[0].role };
  }

  async logout(sid: string) {
    await this.redis.del(`admin_session:${sid}`);
  }
}
