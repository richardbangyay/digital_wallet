import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { Client } from 'pg';
import pino from 'pino';
import type { Express } from 'express';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { buildContainer, type Container } from '../src/container';
import { migrate } from '../src/scripts/migrate';
import { MockPlaidGateway } from '../src/services/plaidGateway';
import { ConsoleSmsSender } from '../src/services/smsSender';

export interface TestEnv {
  c: Container;
  app: Express;
  plaid: MockPlaidGateway;
  sms: ConsoleSmsSender;
}

/** Fresh schema + flushed Redis DB, then a container wired with the in-memory Plaid and SMS fakes. */
export async function setupTestEnv(): Promise<TestEnv> {
  const config = loadConfig();
  const admin = new Client({ connectionString: config.DATABASE_URL });
  await admin.connect();
  await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(config.DATABASE_URL, () => undefined);

  const plaid = new MockPlaidGateway();
  const sms = new ConsoleSmsSender();
  const c = buildContainer(config, pino({ level: process.env.TEST_LOG_LEVEL ?? 'silent' }), { plaid, sms });
  await c.redis.flushdb();
  return { c, app: createApp(c), plaid, sms };
}

let phoneCounter = 0;
export function uniquePhone(): string {
  phoneCounter += 1;
  return `+1415${String(Date.now() % 1_000_000).padStart(6, '0').slice(0, 3)}${String(phoneCounter).padStart(4, '0')}`;
}

export function lastOtp(sms: ConsoleSmsSender, phone: string): string {
  const msg = [...sms.outbox].reverse().find((m) => m.to === phone);
  if (!msg) throw new Error(`no SMS sent to ${phone}`);
  return /(\d{6})/.exec(msg.body)![1];
}

export interface TestUser {
  id: string;
  phone: string;
  deviceId: string;
  token: string;
  keys: { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject };
}

/** Runs onboarding steps 1-3: OTP request, OTP verify (registration), biometric enrollment. */
export async function signUp(env: TestEnv, opts: { handle?: string } = {}): Promise<TestUser> {
  const phone = uniquePhone();
  const deviceId = `device-${crypto.randomUUID()}`;
  await request(env.app).post('/auth/otp/request').send({ phoneE164: phone }).expect(202);
  const verify = await request(env.app)
    .post('/auth/otp/verify')
    .send({ phoneE164: phone, code: lastOtp(env.sms, phone), deviceId })
    .expect(200);
  const token = verify.body.accessToken as string;

  // Same shape react-native-biometrics produces: RSA-2048, public key as base64 DER SPKI.
  const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  await request(env.app).post('/auth/biometrics/enroll').set('Authorization', `Bearer ${token}`).send({ deviceId, platform: 'IOS', publicKey }).expect(201);

  if (opts.handle) {
    await request(env.app).patch('/me').set('Authorization', `Bearer ${token}`).send({ handle: opts.handle }).expect(200);
  }
  return { id: verify.body.user.id, phone, deviceId, token, keys };
}

export function sign(keys: { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject }, payload: string): string {
  return crypto.sign('sha256', Buffer.from(payload), keys.privateKey).toString('base64');
}

/** Builds a Plaid-Verification JWT exactly like Plaid does, signed with the mock gateway's key. */
export function plaidWebhookJwt(plaid: MockPlaidGateway, rawBody: string, opts: { iat?: number; key?: crypto.KeyObject } = {}): string {
  return jwt.sign(
    { iat: opts.iat ?? Math.floor(Date.now() / 1000), request_body_sha256: crypto.createHash('sha256').update(rawBody).digest('hex') },
    (opts.key ?? plaid.webhookKeys.privateKey).export({ format: 'pem', type: 'pkcs8' }),
    { algorithm: 'ES256', keyid: plaid.webhookKeyId },
  );
}

export function sendPlaidWebhook(env: TestEnv, body: object) {
  const raw = JSON.stringify(body);
  return request(env.app)
    .post('/webhooks/plaid')
    .set('Content-Type', 'application/json')
    .set('Plaid-Verification', plaidWebhookJwt(env.plaid, raw))
    .send(raw);
}

/** Onboarding step 5A/5B: complete Plaid IDV and deliver the STATUS_UPDATED webhook. */
export async function passKyc(env: TestEnv, user: TestUser, status: 'success' | 'failed' | 'pending_review' = 'success') {
  const idvId = env.plaid.completeIdv(user.id, status);
  await sendPlaidWebhook(env, { webhook_type: 'IDENTITY_VERIFICATION', webhook_code: 'STATUS_UPDATED', identity_verification_id: idvId }).expect(200);
}

/** Onboarding step 5C: link a bank account through Plaid Link + token exchange. */
export async function linkBank(env: TestEnv, user: TestUser): Promise<string> {
  const res = await request(env.app)
    .post('/wallet/plaid/exchange-token')
    .set('Authorization', `Bearer ${user.token}`)
    .send({ publicToken: `public-sandbox-${crypto.randomUUID()}`, accountId: `acct_${crypto.randomBytes(4).toString('hex')}1234` })
    .expect(201);
  return res.body.id;
}

/** Cash-in and settle it, so the wallet actually holds `cents`. */
export async function fundWallet(env: TestEnv, user: TestUser, bankId: string, cents: number) {
  const res = await request(env.app)
    .post('/wallet/cash-in')
    .set('Authorization', `Bearer ${user.token}`)
    .set('Idempotency-Key', crypto.randomUUID())
    .send({ plaidItemId: bankId, amountCents: cents })
    .expect(202);
  const { rows } = await env.c.db.query(`SELECT plaid_transfer_id FROM transactions WHERE id = $1`, [res.body.id]);
  env.plaid.emitTransferEvent(rows[0].plaid_transfer_id, 'settled');
  await sendPlaidWebhook(env, { webhook_type: 'TRANSFER', webhook_code: 'TRANSFER_EVENTS_UPDATE' }).expect(200);
  return res.body.id as string;
}

export async function verifiedFundedUser(env: TestEnv, cents: number, handle?: string) {
  const user = await signUp(env, { handle });
  await passKyc(env, user);
  const bankId = await linkBank(env, user);
  if (cents > 0) await fundWallet(env, user, bankId, cents);
  return { user, bankId };
}

export function auth(user: TestUser) {
  return { Authorization: `Bearer ${user.token}` };
}

export async function balance(env: TestEnv, user: TestUser): Promise<number> {
  const res = await request(env.app).get('/wallet').set(auth(user)).expect(200);
  return res.body.balanceCents;
}
