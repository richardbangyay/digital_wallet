import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auth, lastOtp, setupTestEnv, sign, signUp, uniquePhone, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await setupTestEnv();
});
afterAll(async () => {
  await env.c.close();
});

describe('onboarding steps 1-2: OTP sign-up', () => {
  it('rejects non-E.164 numbers', async () => {
    const res = await request(env.app).post('/auth/otp/request').send({ phoneE164: '4155550123' });
    expect(res.status).toBe(400);
  });

  it('registers a new user as TIER_0_UNVERIFIED / NOT_STARTED and stores only a hash of the code', async () => {
    const phone = uniquePhone();
    await request(env.app).post('/auth/otp/request').send({ phoneE164: phone }).expect(202);
    const code = lastOtp(env.sms, phone);
    const { rows } = await env.c.db.query(`SELECT otp_hash, expires_at - created_at AS ttl FROM otp_verifications WHERE phone_e164 = $1`, [phone]);
    expect(rows[0].otp_hash).not.toContain(code);
    expect(rows[0].otp_hash).toHaveLength(64);

    const res = await request(env.app).post('/auth/otp/verify').send({ phoneE164: phone, code, deviceId: 'device-aaaaaaaa' }).expect(200);
    expect(res.body.isNewUser).toBe(true);
    expect(res.body.biometricEnrollmentRequired).toBe(true);
    expect(res.body.user).toMatchObject({ tier: 'TIER_0_UNVERIFIED', kycStatus: 'NOT_STARTED' });
    expect(res.body.idleTimeoutSeconds).toBe(180);

    // Codes are single use.
    await request(env.app).post('/auth/otp/verify').send({ phoneE164: phone, code, deviceId: 'device-aaaaaaaa' }).expect(401);
  });

  it('locks the code after 3 wrong attempts (even if the right code is tried next)', async () => {
    const phone = uniquePhone();
    await request(env.app).post('/auth/otp/request').send({ phoneE164: phone }).expect(202);
    const code = lastOtp(env.sms, phone);
    const wrong = code === '000000' ? '111111' : '000000';
    const r1 = await request(env.app).post('/auth/otp/verify').send({ phoneE164: phone, code: wrong, deviceId: 'device-bbbbbbbb' });
    expect(r1.body).toMatchObject({ error: 'OTP_INVALID', details: { attemptsRemaining: 2 } });
    await request(env.app).post('/auth/otp/verify').send({ phoneE164: phone, code: wrong, deviceId: 'device-bbbbbbbb' }).expect(401);
    const r3 = await request(env.app).post('/auth/otp/verify').send({ phoneE164: phone, code: wrong, deviceId: 'device-bbbbbbbb' });
    expect(r3.body.error).toBe('OTP_LOCKED');
    const r4 = await request(env.app).post('/auth/otp/verify').send({ phoneE164: phone, code, deviceId: 'device-bbbbbbbb' });
    expect(r4.status).toBe(401);
    expect(r4.body.error).toBe('OTP_EXPIRED');
  });

  it('expires codes after the TTL', async () => {
    const phone = uniquePhone();
    await request(env.app).post('/auth/otp/request').send({ phoneE164: phone }).expect(202);
    await env.c.db.query(`UPDATE otp_verifications SET expires_at = NOW() - INTERVAL '1 second' WHERE phone_e164 = $1`, [phone]);
    const res = await request(env.app).post('/auth/otp/verify').send({ phoneE164: phone, code: lastOtp(env.sms, phone), deviceId: 'device-cccccccc' });
    expect(res.body.error).toBe('OTP_EXPIRED');
  });

  it('rate-limits OTP requests per phone', async () => {
    const phone = uniquePhone();
    for (let i = 0; i < 3; i++) await request(env.app).post('/auth/otp/request').send({ phoneE164: phone }).expect(202);
    const res = await request(env.app).post('/auth/otp/request').send({ phoneE164: phone });
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('OTP_RATE_LIMITED');
  });
});

describe('onboarding step 3 + re-login: hardware-backed biometric challenge-response', () => {
  it('logs in by signing a single-use challenge with the enrolled key', async () => {
    const user = await signUp(env);
    const { body } = await request(env.app).post('/auth/biometrics/challenge').send({ phoneE164: user.phone, deviceId: user.deviceId }).expect(200);
    const signature = sign(user.keys, body.challenge);
    const res = await request(env.app).post('/auth/biometrics/verify').send({ phoneE164: user.phone, deviceId: user.deviceId, signature }).expect(200);
    expect(res.body.accessToken).toBeTruthy();
    await request(env.app).get('/me').set('Authorization', `Bearer ${res.body.accessToken}`).expect(200);

    // Replaying the same signature fails: the challenge was consumed.
    const replay = await request(env.app).post('/auth/biometrics/verify').send({ phoneE164: user.phone, deviceId: user.deviceId, signature });
    expect(replay.body.error).toBe('CHALLENGE_EXPIRED');
  });

  it('rejects a signature from a different key (e.g. a hooked "success" on a rooted device)', async () => {
    const user = await signUp(env);
    const { body } = await request(env.app).post('/auth/biometrics/challenge').send({ phoneE164: user.phone, deviceId: user.deviceId }).expect(200);
    const attacker = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const res = await request(env.app)
      .post('/auth/biometrics/verify')
      .send({ phoneE164: user.phone, deviceId: user.deviceId, signature: sign(attacker, body.challenge) });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('BIOMETRIC_VERIFICATION_FAILED');
  });

  it('issues challenges for unknown phones too (no user enumeration) but never logs them in', async () => {
    const phone = uniquePhone();
    const { body } = await request(env.app).post('/auth/biometrics/challenge').send({ phoneE164: phone, deviceId: 'device-unknown1' }).expect(200);
    const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    await request(env.app).post('/auth/biometrics/verify').send({ phoneE164: phone, deviceId: 'device-unknown1', signature: sign(keys, body.challenge) }).expect(401);
  });

  it('refuses enrollment for a device other than the one in the session', async () => {
    const user = await signUp(env);
    const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const res = await request(env.app)
      .post('/auth/biometrics/enroll')
      .set(auth(user))
      .send({ deviceId: 'device-someone-else', platform: 'ANDROID', publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') });
    expect(res.body.error).toBe('DEVICE_MISMATCH');
  });
});

describe('server-enforced 3-minute idle session', () => {
  it('slides the Redis TTL back to 180s on each request', async () => {
    const user = await signUp(env);
    const sid = (await import('jsonwebtoken')).default.decode(user.token) as { sid: string };
    await env.c.redis.expire(`session:${sid.sid}`, 30);
    await request(env.app).get('/me').set(auth(user)).expect(200);
    const ttl = await env.c.redis.ttl(`session:${sid.sid}`);
    expect(ttl).toBeGreaterThan(170);
    expect(ttl).toBeLessThanOrEqual(180);
  });

  it('returns SESSION_EXPIRED once the idle window lapses, even with a valid JWT', async () => {
    const user = await signUp(env);
    const sid = (await import('jsonwebtoken')).default.decode(user.token) as { sid: string };
    await env.c.redis.pexpire(`session:${sid.sid}`, 1);
    await new Promise((r) => setTimeout(r, 20));
    const res = await request(env.app).get('/me').set(auth(user));
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('SESSION_EXPIRED');
  });

  it('logout deletes the session immediately', async () => {
    const user = await signUp(env);
    await request(env.app).post('/auth/logout').set(auth(user)).expect(204);
    const res = await request(env.app).get('/me').set(auth(user));
    expect(res.body.error).toBe('SESSION_EXPIRED');
  });

  it('rejects forged tokens', async () => {
    const res = await request(env.app).get('/me').set('Authorization', 'Bearer not.a.jwt');
    expect(res.body.error).toBe('INVALID_TOKEN');
  });
});

describe('view-only profile (onboarding step 4)', () => {
  it('lets TIER_0 users set a handle and see a $0.00 wallet, fees and limits', async () => {
    const user = await signUp(env, { handle: `viewer_${Date.now() % 100000}` });
    const w = await request(env.app).get('/wallet').set(auth(user)).expect(200);
    expect(w.body).toMatchObject({ balanceCents: 0, canMoveMoney: false, tier: 'TIER_0_UNVERIFIED' });
    const fl = await request(env.app).get('/wallet/fees-limits').set(auth(user)).expect(200);
    expect(fl.body.limits.TIER_1_VERIFIED.cashIn.daily).toBe(100_000);
  });

  it('rejects duplicate handles', async () => {
    const handle = `dup_${Date.now() % 100000}`;
    await signUp(env, { handle });
    const other = await signUp(env);
    const res = await request(env.app).patch('/me').set(auth(other)).send({ handle });
    expect(res.status).toBe(409);
  });
});
