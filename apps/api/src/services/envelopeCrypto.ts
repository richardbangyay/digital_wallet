import crypto from 'node:crypto';
import { DecryptCommand, GenerateDataKeyCommand, KMSClient } from '@aws-sdk/client-kms';
import type { Config } from '../config';

/**
 * Envelope encryption (spec §6): each secret gets a fresh 256-bit data key; the data key is wrapped by
 * a master key held in KMS (or, for local dev, an env-provided master key). A database dump alone never
 * exposes live Plaid access tokens or admin TOTP secrets.
 */
export interface KeyProvider {
  readonly id: 'local' | 'aws-kms';
  generateDataKey(): Promise<{ plaintext: Buffer; wrapped: Buffer }>;
  unwrapDataKey(wrapped: Buffer): Promise<Buffer>;
}

interface Envelope {
  v: 1;
  kp: KeyProvider['id'];
  ek: string; // wrapped data key (base64)
  iv: string;
  tag: string;
  ct: string;
}

function aesGcmEncrypt(key: Buffer, plaintext: Buffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, ct, tag: cipher.getAuthTag() };
}

function aesGcmDecrypt(key: Buffer, iv: Buffer, ct: Buffer, tag: Buffer) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export class LocalKeyProvider implements KeyProvider {
  readonly id = 'local' as const;
  private readonly master: Buffer;
  constructor(masterKeyBase64: string) {
    this.master = Buffer.from(masterKeyBase64, 'base64');
    if (this.master.length !== 32) throw new Error('LOCAL_MASTER_KEY must be 32 bytes, base64-encoded');
  }
  async generateDataKey() {
    const plaintext = crypto.randomBytes(32);
    const { iv, ct, tag } = aesGcmEncrypt(this.master, plaintext);
    return { plaintext, wrapped: Buffer.concat([iv, tag, ct]) };
  }
  async unwrapDataKey(wrapped: Buffer) {
    return aesGcmDecrypt(this.master, wrapped.subarray(0, 12), wrapped.subarray(28), wrapped.subarray(12, 28));
  }
}

export class AwsKmsKeyProvider implements KeyProvider {
  readonly id = 'aws-kms' as const;
  constructor(
    private readonly kms: KMSClient,
    private readonly keyId: string,
  ) {}
  async generateDataKey() {
    const out = await this.kms.send(new GenerateDataKeyCommand({ KeyId: this.keyId, KeySpec: 'AES_256' }));
    if (!out.Plaintext || !out.CiphertextBlob) throw new Error('KMS GenerateDataKey returned no key');
    return { plaintext: Buffer.from(out.Plaintext), wrapped: Buffer.from(out.CiphertextBlob) };
  }
  async unwrapDataKey(wrapped: Buffer) {
    const out = await this.kms.send(new DecryptCommand({ CiphertextBlob: wrapped, KeyId: this.keyId }));
    if (!out.Plaintext) throw new Error('KMS Decrypt returned no key');
    return Buffer.from(out.Plaintext);
  }
}

export function createKeyProvider(cfg: Config): KeyProvider {
  if (cfg.KEY_PROVIDER === 'aws-kms') {
    return new AwsKmsKeyProvider(new KMSClient({ region: cfg.AWS_REGION }), cfg.AWS_KMS_KEY_ID!);
  }
  return new LocalKeyProvider(cfg.LOCAL_MASTER_KEY!);
}

export class EnvelopeCrypto {
  constructor(private readonly provider: KeyProvider) {}

  async encrypt(plaintext: string): Promise<string> {
    const { plaintext: dataKey, wrapped } = await this.provider.generateDataKey();
    try {
      const { iv, ct, tag } = aesGcmEncrypt(dataKey, Buffer.from(plaintext, 'utf8'));
      const env: Envelope = {
        v: 1,
        kp: this.provider.id,
        ek: wrapped.toString('base64'),
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
        ct: ct.toString('base64'),
      };
      return Buffer.from(JSON.stringify(env)).toString('base64');
    } finally {
      dataKey.fill(0);
    }
  }

  async decrypt(serialized: string): Promise<string> {
    const env = JSON.parse(Buffer.from(serialized, 'base64').toString('utf8')) as Envelope;
    if (env.v !== 1) throw new Error('Unsupported envelope version');
    if (env.kp !== this.provider.id) throw new Error(`Envelope was sealed by key provider ${env.kp}`);
    const dataKey = await this.provider.unwrapDataKey(Buffer.from(env.ek, 'base64'));
    try {
      return aesGcmDecrypt(dataKey, Buffer.from(env.iv, 'base64'), Buffer.from(env.ct, 'base64'), Buffer.from(env.tag, 'base64')).toString('utf8');
    } finally {
      dataKey.fill(0);
    }
  }
}
