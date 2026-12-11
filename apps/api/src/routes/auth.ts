import { Router } from 'express';
import { z } from 'zod';
import type { Container } from '../container';
import { e164 } from '../lib/phone';
import { requireActiveSession } from '../middleware/sessionGuard';
import { clientInfo } from './util';

const deviceId = z.string().trim().min(8).max(128);

export function authRoutes(c: Container) {
  const r = Router();
  const session = requireActiveSession(c.sessions);

  /** Step 1: send a 6-digit SMS code. */
  r.post('/otp/request', async (req, res) => {
    const body = z.object({ phoneE164: e164 }).parse(req.body);
    const out = await c.auth.requestOtp(body.phoneE164, clientInfo(req));
    res.status(202).json({ sent: true, ...out });
  });

  /** Step 2: verify the code; registers new users as TIER_0_UNVERIFIED and returns a 180s-idle session. */
  r.post('/otp/verify', async (req, res) => {
    const body = z.object({ phoneE164: e164, code: z.string().regex(/^\d{6}$/), deviceId }).parse(req.body);
    res.json(await c.auth.verifyOtp(body, clientInfo(req)));
  });

  /** Step 3: register the device's hardware-backed public key. */
  r.post('/biometrics/enroll', session, async (req, res) => {
    const body = z
      .object({ deviceId, platform: z.enum(['IOS', 'ANDROID']), publicKey: z.string().min(40).max(4096) })
      .parse(req.body);
    res.status(201).json(await c.auth.enrollBiometrics(req.user!.id, req.user!.deviceId, body, clientInfo(req)));
  });

  /** Re-login (and after auto-logoff): get a single-use nonce to sign with the biometric key. */
  r.post('/biometrics/challenge', async (req, res) => {
    const body = z.object({ phoneE164: e164, deviceId }).parse(req.body);
    res.json(await c.auth.issueChallenge(body, clientInfo(req)));
  });

  r.post('/biometrics/verify', async (req, res) => {
    const body = z.object({ phoneE164: e164, deviceId, signature: z.string().min(16).max(2048) }).parse(req.body);
    res.json(await c.auth.verifyBiometric(body, clientInfo(req)));
  });

  /** Explicit logout (also called by the app's inactivity provider) deletes the Redis session. */
  r.post('/logout', session, async (req, res) => {
    await c.auth.logout(req.user!.sessionId, req.user!.id);
    res.status(204).end();
  });

  return r;
}
