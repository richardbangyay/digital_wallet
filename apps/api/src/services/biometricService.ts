import crypto from 'node:crypto';
import type { RedisClient } from '../lib/redis';
import { badRequest } from '../lib/errors';

const CHALLENGE_TTL_SECONDS = 60;

/**
 * Accepts the public key the device produced inside the Secure Enclave / Android Keystore.
 * react-native-biometrics returns base64 DER (SubjectPublicKeyInfo) without PEM armour; we also accept PEM.
 * Returns a normalized PEM string (what the spec stores in user_devices.biometric_public_key).
 */
export function normalizePublicKey(input: string): string {
  const trimmed = input.trim();
  let key: crypto.KeyObject;
  try {
    key = trimmed.includes('BEGIN')
      ? crypto.createPublicKey(trimmed)
      : crypto.createPublicKey({ key: Buffer.from(trimmed, 'base64'), format: 'der', type: 'spki' });
  } catch {
    throw badRequest('INVALID_PUBLIC_KEY', 'Public key is not a valid SPKI RSA/EC key');
  }
  const type = key.asymmetricKeyType;
  const details = key.asymmetricKeyDetails ?? {};
  if (type === 'rsa' && (details.modulusLength ?? 0) < 2048) throw badRequest('INVALID_PUBLIC_KEY', 'RSA keys must be at least 2048 bits');
  if (type === 'ec' && details.namedCurve !== 'prime256v1') throw badRequest('INVALID_PUBLIC_KEY', 'EC keys must use P-256');
  if (type !== 'rsa' && type !== 'ec') throw badRequest('INVALID_PUBLIC_KEY', `Unsupported key type ${type}`);
  return key.export({ format: 'pem', type: 'spki' }).toString();
}

/** Verifies an RSA-PKCS1v1.5/SHA-256 or ECDSA/SHA-256 (DER) signature over the exact challenge string. */
export function verifySignature(publicKeyPem: string, payload: string, signatureBase64: string): boolean {
  try {
    return crypto.verify('sha256', Buffer.from(payload, 'utf8'), publicKeyPem, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

/** Single-use nonces for the biometric challenge-response login (spec §4B). */
export class BiometricChallengeStore {
  constructor(private readonly redis: RedisClient) {}

  private key(phoneE164: string, deviceId: string) {
    return `bio_challenge:${phoneE164}:${deviceId}`;
  }

  async issue(phoneE164: string, deviceId: string): Promise<{ challenge: string; expiresInSeconds: number }> {
    const challenge = `pulsewallet-login:${Date.now()}:${crypto.randomBytes(32).toString('base64url')}`;
    await this.redis.set(this.key(phoneE164, deviceId), challenge, 'EX', CHALLENGE_TTL_SECONDS);
    return { challenge, expiresInSeconds: CHALLENGE_TTL_SECONDS };
  }

  /** Atomically reads and deletes the challenge so it can never be replayed. */
  async consume(phoneE164: string, deviceId: string): Promise<string | null> {
    return this.redis.getdel(this.key(phoneE164, deviceId));
  }
}
