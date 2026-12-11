# Auth & sessions

## Sign-up: OTP (onboarding steps 1-2)

1. `POST /auth/otp/request { phoneE164 }` validates E.164, rate-limits (3 per phone per 10 min, `OTP_IP_LIMIT_PER_HOUR` per IP), retires earlier live codes for that phone, stores `HMAC-SHA256(OTP_PEPPER, phone:code)` with a 5-minute expiry and sends the SMS.
2. `POST /auth/otp/verify { phoneE164, code, deviceId }` locks the latest live row (`FOR UPDATE`), counts the attempt, compares in constant time, and consumes the code on success. The 3rd wrong attempt burns the code (`OTP_LOCKED`). On success the user is created if new (`TIER_0_UNVERIFIED`, `NOT_STARTED`), an audit row is written (`USER_REGISTERED` or `OTP_VERIFIED`), and a session is returned with `biometricEnrollmentRequired`.

With `OTP_PROVIDER=twilio-verify` Twilio generates and checks the code; we still keep the `otp_verifications` row (with a marker instead of a hash) so expiry, attempt limits and audit stay in our database.

## Biometric enrollment and login (step 3, re-login)

```mermaid
sequenceDiagram
  participant App
  participant HW as Secure Enclave / Keystore
  participant API
  participant Redis
  Note over App,API: Enrollment (right after OTP, with the OTP session)
  App->>HW: createKeys()
  HW-->>App: publicKey (base64 SPKI); private key never leaves hardware
  App->>API: POST /auth/biometrics/enroll {deviceId, platform, publicKey}
  API->>API: normalize to PEM, require RSA>=2048 or EC P-256, store in user_devices
  Note over App,API: Login / unlock after auto-logoff
  App->>API: POST /auth/biometrics/challenge {phoneE164, deviceId}
  API->>Redis: SET bio_challenge:<phone>:<device> <nonce> EX 60
  API-->>App: challenge
  App->>HW: createSignature(challenge)  (prompts FaceID / fingerprint)
  App->>API: POST /auth/biometrics/verify {phoneE164, deviceId, signature}
  API->>Redis: GETDEL challenge (single use)
  API->>API: crypto.verify(sha256, challenge, publicKey, signature)
  API-->>App: accessToken (new 180s session)
```

Why: a local `if (biometricSuccess)` can be hooked on a rooted or jailbroken phone. A signature from a hardware-bound key cannot be forged without the device and the user's biometric.

- Enrollment requires the `deviceId` in the request to match the session's device (`DEVICE_MISMATCH`).
- `/challenge` answers for unknown phones too, so it cannot be used to discover which numbers have accounts.
- Failed verifications are audited (`BIOMETRIC_LOGIN_FAILED`) and rate-limited per phone.
- A new phone (new `deviceId`) must go through OTP again and enroll its own key.

## Sessions: server-enforced 3-minute idle logoff

A session is two things:

- a JWT (`HS256`, `sub` = user id, `sid`, `deviceId`, 12h hard expiry) that proves identity, and
- a Redis key `session:<sid>` with a **180-second TTL** that proves the session is still alive.

`requireActiveSession` (`src/middleware/sessionGuard.ts`) verifies the JWT and runs `EXPIRE session:<sid> 180`. Redis returns 0 if the key is gone, giving `401 SESSION_EXPIRED` ("Logged out due to 3 minutes of inactivity…"). Otherwise the TTL slides forward. One round trip, no race.

Other ways a session ends:

- `POST /auth/logout` deletes the key (the mobile app calls this on its own 3-minute timer and when backgrounded too long).
- An admin freezing the account calls `destroyAllForUser`, which deletes every session in the `session_by_user:<id>` set.

The mobile app mirrors the timer client-side (`InactivityProvider`) for UX, but the server is authoritative. A tampered client that ignores its timer still gets `SESSION_EXPIRED`.

## Admin authentication

- `admin_users` rows have an scrypt password hash (`N=16384, r=8, p=1`) and an envelope-encrypted TOTP secret.
- `POST /admin/auth/login { email, password, totpCode }` needs both factors. Five attempts per email per 15 min. Failures are audited (`ADMIN_LOGIN_FAILED`), and the response does not reveal which factor was wrong.
- Admin sessions use a separate secret (`ADMIN_JWT_SECRET`) and Redis key `admin_session:<sid>` with a 15-minute idle TTL.
- The role is re-read from the database on every request, so demoting or disabling an admin takes effect immediately.
- Bootstrap the first admin with `npm run create-admin -w apps/api -- <email> <password> SUPER_ADMIN`; SUPER_ADMINs can create more with `POST /admin/admins`.
- Locked out in local dev? `npm run admin-code -w apps/api -- <email> [new-password]` prints the current expected TOTP code, optionally resets the password, and clears the login rate limit (refuses in production).

The spec also calls for hardware MFA (WebAuthn) and VPN/SSO in front of the dashboard. TOTP is implemented; WebAuthn and SSO are listed in [Security & compliance](Security-and-Compliance.md) as production follow-ups.
