# Getting started

## Prerequisites

- Node.js 20+ (22 recommended) and npm 10+
- Docker (for Postgres 16 and Redis), or local installs of both
- For the mobile app: Xcode 16+ (iOS) and/or Android Studio, and a physical device or simulator with biometrics enrolled

No Plaid or Twilio credentials are needed for local development: the API ships with a built-in mock Plaid (`PLAID_MODE=mock`) and logs SMS codes instead of sending them (`SMS_SENDER=console`).

## 1. Install and start the data stores

```bash
npm install                         # installs apps/api and apps/admin (workspaces)
docker compose up -d postgres redis # Postgres on :5432 (db "wallet" + "wallet_test"), Redis on :6379
```

## 2. Run the API

```bash
cp apps/api/.env.example apps/api/.env   # dev defaults; never use these secrets anywhere real
npm run migrate                          # applies apps/api/migrations/*.sql
npm run seed                             # optional: @alex and @sam, $500 each, one payment between them
npm run dev:api                          # http://localhost:4000  (GET /health)
```

## 3. Run the admin dashboard

```bash
# create your first admin; prints a TOTP secret, add it to any authenticator app
npm run create-admin -w apps/api -- you@example.com 'a-long-password-here' SUPER_ADMIN
cp apps/admin/.env.example apps/admin/.env.local
npm run dev:admin                        # http://localhost:3000
```

Sign in with the email, password and the 6-digit code from your authenticator.

**Can't sign in?** The login page shows one generic error for a wrong email, password or code. Locally, run:

```bash
npm run admin-code -w apps/api -- you@example.com                    # prints the code the API expects right now
npm run admin-code -w apps/api -- you@example.com 'new-long-password' # same, and resets the password
```

It also clears the 5-tries-per-15-minutes login lockout. In development, the API terminal logs which part of a failed sign-in was wrong (`NO_SUCH_ADMIN`, `WRONG_PASSWORD`, `WRONG_TOTP` or `ADMIN_DISABLED`); a browser password manager autofilling an old password is a common cause of `WRONG_PASSWORD`. If the printed code works but your app's code doesn't, re-add the TOTP secret it prints to your authenticator as a **time-based** key, and check that your computer's clock is set automatically. The script refuses to run with `NODE_ENV=production`.

## 4. Run the mobile app

The app uses native modules (Secure Enclave / Keystore biometrics, Plaid Link), so it runs in an Expo **development build**, not Expo Go.

```bash
cd apps/mobile
npm install
# point the app at your API: edit app.json -> expo.extra.apiBaseUrl, or
export EXPO_PUBLIC_API_BASE_URL=http://<your-LAN-IP>:4000   # Android emulator: http://10.0.2.2:4000
npx expo run:ios        # or: npx expo run:android   (runs `expo prebuild` to generate native projects)
```

The iOS Simulator supports Face ID: *Features → Face ID → Enrolled*, then *Matching Face* when prompted.

## 5. Walk the whole flow with curl (no phone needed)

With the API running in mock mode, `/dev/*` helper routes let you play every step. They are mounted only when `PLAID_MODE=mock` and `NODE_ENV` is not `production`.

```bash
API=http://localhost:4000
PHONE=+14155550199; DEVICE=device-curl-0001

# Steps 1-2: OTP sign-up (read the code from the dev SMS outbox)
curl -s -XPOST $API/auth/otp/request -H 'content-type: application/json' -d "{\"phoneE164\":\"$PHONE\"}"
CODE=$(curl -s $API/dev/sms/$PHONE | sed -E 's/.*code is ([0-9]{6}).*/\1/')
TOKEN=$(curl -s -XPOST $API/auth/otp/verify -H 'content-type: application/json' \
  -d "{\"phoneE164\":\"$PHONE\",\"code\":\"$CODE\",\"deviceId\":\"$DEVICE\"}" | sed -E 's/.*"accessToken":"([^"]+)".*/\1/')
AUTH="Authorization: Bearer $TOKEN"

# Step 4: view-only wallet ($0.00, canMoveMoney=false)
curl -s $API/wallet -H "$AUTH"

# Step 5A: Add Cash -> KYC link token; 5B: simulate Plaid IDV success + webhook
curl -s -XPOST $API/wallet/cash-in/link-token -H "$AUTH"
USER_ID=$(curl -s $API/me -H "$AUTH" | sed -E 's/.*"id":"([^"]+)".*/\1/')
curl -s -XPOST $API/dev/plaid/idv -H 'content-type: application/json' -d "{\"userId\":\"$USER_ID\",\"status\":\"success\"}"

# Step 5C: link a bank and cash in $50
BANK=$(curl -s -XPOST $API/wallet/plaid/exchange-token -H "$AUTH" -H 'content-type: application/json' \
  -d '{"publicToken":"public-sandbox-demo","accountId":"acct_demo_0000"}' | sed -E 's/.*"id":"([^"]+)".*/\1/')
TX=$(curl -s -XPOST $API/wallet/cash-in -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" -H 'content-type: application/json' \
  -d "{\"plaidItemId\":\"$BANK\",\"amountCents\":5000}")
echo $TX   # status PENDING, balance still $0

# Settle the ACH (what Plaid's TRANSFER_EVENTS_UPDATE webhook would trigger)
TRANSFER=$(psql postgres://wallet:wallet@localhost:5432/wallet -Atc "select plaid_transfer_id from transactions order by created_at desc limit 1")
curl -s -XPOST $API/dev/plaid/transfer-event -H 'content-type: application/json' -d "{\"transferId\":\"$TRANSFER\",\"eventType\":\"settled\"}"
curl -s $API/wallet -H "$AUTH"   # balanceCents: 5000

# Pay @sam (from the seed) $12.34
curl -s -XPOST $API/wallet/p2p -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" -H 'content-type: application/json' \
  -d '{"recipient":"@sam","amountCents":1234,"note":"lunch"}'
```

Sessions idle out after 180 seconds; if you pause longer, request a new OTP. (Biometric login needs a device key; see [Auth & sessions](Auth-and-Sessions.md).)

## Common tasks

| Task | Command |
| --- | --- |
| Run all API tests | `npm test` (needs Postgres + Redis running; uses DB `wallet_test` and Redis DB 15) |
| Typecheck API + admin | `npm run typecheck` |
| Typecheck / test mobile | `cd apps/mobile && npm run typecheck && npm test` |
| New migration | add `apps/api/migrations/00N_description.sql`, run `npm run migrate` |
| Reset local DB | `docker compose down -v && docker compose up -d postgres redis && npm run migrate` |
| Full stack in Docker | `docker compose --profile apps up --build` |

## Troubleshooting

- **`Invalid configuration: JWT_SECRET …`**: you have no `apps/api/.env`. Copy `.env.example`.
- **`SESSION_EXPIRED` on every call**: more than 180s passed since your last request. That is the feature. Log in again.
- **`OTP_RATE_LIMITED`**: 3 codes per phone per 10 minutes. Flush with `redis-cli --scan --pattern 'rl:*' | xargs redis-cli del`.
- **Android emulator can't reach the API**: use `http://10.0.2.2:4000`, not `localhost`.
- **Admin login always fails**: check your machine clock (TOTP allows ±30s of drift).
