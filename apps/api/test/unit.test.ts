import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { centsToDecimalString, formatUsd } from '../src/lib/money';
import { base32Decode, base32Encode, hashPassword, totp, verifyPassword, verifyTotp } from '../src/services/adminAuthService';
import { toCsv } from '../src/services/adminService';
import { normalizePublicKey, verifySignature } from '../src/services/biometricService';
import { EnvelopeCrypto, LocalKeyProvider } from '../src/services/envelopeCrypto';
import { mapIdvStatus } from '../src/services/kycService';

describe('money', () => {
  it('formats cents without floating point', () => {
    expect(centsToDecimalString(0)).toBe('0.00');
    expect(centsToDecimalString(5)).toBe('0.05');
    expect(centsToDecimalString(123456)).toBe('1234.56');
    expect(centsToDecimalString(-250)).toBe('-2.50');
    expect(centsToDecimalString(9007199254740993n)).toBe('90071992547409.93');
    expect(formatUsd(1999)).toBe('$19.99');
  });
});

describe('TOTP (RFC 6238)', () => {
  // RFC 6238 Appendix B test secret ("12345678901234567890" ASCII), SHA-1.
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it('round-trips base32', () => {
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
  });
  it('matches the RFC test vectors (last 6 digits)', () => {
    expect(totp(secret, 59_000)).toBe('287082');
    expect(totp(secret, 1_111_111_109_000)).toBe('081804');
    expect(totp(secret, 2_000_000_000_000)).toBe('279037');
  });
  it('accepts one step of clock drift and rejects others', () => {
    const now = 1_700_000_000_000;
    expect(verifyTotp(secret, totp(secret, now - 30_000), now)).toBe(true);
    expect(verifyTotp(secret, totp(secret, now - 90_000), now)).toBe(false);
    expect(verifyTotp(secret, '000000', now)).toBe(totp(secret, now) === '000000');
  });
});

describe('admin passwords', () => {
  it('hashes with scrypt and verifies', () => {
    const h = hashPassword('correct horse battery staple');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(verifyPassword('correct horse battery staple', h)).toBe(true);
    expect(verifyPassword('wrong', h)).toBe(false);
  });
});

describe('envelope encryption', () => {
  const ec = new EnvelopeCrypto(new LocalKeyProvider(Buffer.alloc(32, 1).toString('base64')));
  it('round-trips and uses a fresh data key each time', async () => {
    const a = await ec.encrypt('access-sandbox-123');
    const b = await ec.encrypt('access-sandbox-123');
    expect(a).not.toBe(b);
    expect(a).not.toContain('access-sandbox');
    expect(await ec.decrypt(a)).toBe('access-sandbox-123');
  });
  it('detects tampering', async () => {
    const env = JSON.parse(Buffer.from(await ec.encrypt('secret'), 'base64').toString());
    const ct = Buffer.from(env.ct, 'base64');
    ct[0] ^= 0xff;
    env.ct = ct.toString('base64');
    await expect(ec.decrypt(Buffer.from(JSON.stringify(env)).toString('base64'))).rejects.toThrow();
  });
  it('cannot be opened with a different master key', async () => {
    const other = new EnvelopeCrypto(new LocalKeyProvider(Buffer.alloc(32, 2).toString('base64')));
    await expect(other.decrypt(await ec.encrypt('secret'))).rejects.toThrow();
  });
});

describe('biometric keys', () => {
  it('normalizes react-native-biometrics base64 DER keys to PEM and verifies signatures', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = normalizePublicKey(publicKey.export({ format: 'der', type: 'spki' }).toString('base64'));
    expect(pem).toContain('BEGIN PUBLIC KEY');
    const sig = crypto.sign('sha256', Buffer.from('challenge'), privateKey).toString('base64');
    expect(verifySignature(pem, 'challenge', sig)).toBe(true);
    expect(verifySignature(pem, 'other-challenge', sig)).toBe(false);
  });
  it('accepts P-256 EC keys (Secure Enclave)', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pem = normalizePublicKey(publicKey.export({ format: 'pem', type: 'spki' }).toString());
    const sig = crypto.sign('sha256', Buffer.from('x'), privateKey).toString('base64');
    expect(verifySignature(pem, 'x', sig)).toBe(true);
  });
  it('rejects weak or garbage keys', () => {
    const weak = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'pem', type: 'spki' }).toString();
    expect(() => normalizePublicKey(weak)).toThrow(/2048/);
    expect(() => normalizePublicKey('bm90IGEga2V5')).toThrow();
  });
});

describe('KYC status mapping', () => {
  it('maps Plaid IDV statuses per the spec', () => {
    expect(mapIdvStatus('success')).toBe('APPROVED');
    expect(mapIdvStatus('failed')).toBe('REJECTED');
    expect(mapIdvStatus('pending_review')).toBe('NEEDS_REVIEW');
    expect(mapIdvStatus('active')).toBe('PENDING');
  });
});

describe('CSV export', () => {
  it('quotes and neutralizes formula injection', () => {
    const csv = toCsv([{ a: 'x,y', b: '=HYPERLINK("evil")', c: -250, d: null }]);
    expect(csv).toBe('a,b,c,d\n"x,y","\'=HYPERLINK(""evil"")",-250,\n');
  });
});

describe('local-dev admin settings', () => {
  const base = { ...process.env, NODE_ENV: 'development', ADMIN_DEV_FIXED_TOTP: '000000', DEV_ADMIN_EMAIL: 'admin@pulsewallet.local', DEV_ADMIN_PASSWORD: 'pulsewallet-dev-admin' };

  it('are accepted in development and blank means unset', () => {
    expect(loadConfig(base).ADMIN_DEV_FIXED_TOTP).toBe('000000');
    expect(loadConfig({ ...base, ADMIN_DEV_FIXED_TOTP: '' }).ADMIN_DEV_FIXED_TOTP).toBeUndefined();
    expect(() => loadConfig({ ...base, ADMIN_DEV_FIXED_TOTP: '1234' })).toThrow(/6 digits/);
  });

  it('are refused in production', () => {
    const prod = { ...process.env, NODE_ENV: 'production', PLAID_MODE: 'live', PLAID_CLIENT_ID: 'x', PLAID_SECRET: 'x', PLAID_IDV_TEMPLATE_ID: 'x', SMS_SENDER: 'twilio', PLAID_WEBHOOK_VERIFICATION: 'on' };
    expect(() => loadConfig(prod)).not.toThrow();
    expect(() => loadConfig({ ...prod, ADMIN_DEV_FIXED_TOTP: '000000' })).toThrow(/not allowed in production/);
    expect(() => loadConfig({ ...prod, DEV_ADMIN_EMAIL: 'admin@pulsewallet.local' })).toThrow(/not allowed in production/);
  });
});
