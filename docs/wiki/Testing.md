# Testing

## API (`apps/api/test`, Vitest)

Tests run against a **real PostgreSQL and Redis**, because the guarantees that matter (row locks, deadlock avoidance, triggers, constraints, TTLs) only exist in the real engines.

```bash
POSTGRES_PORT=5432 REDIS_PORT=6379 docker compose up -d postgres redis   # creates the wallet_test database too
npm test                              # = npm test -w apps/api
TEST_LOG_LEVEL=error npm test         # show server-side errors while debugging
npx vitest run test/ledger.test.ts -t "double-spend"   # one file / one test (from apps/api)
```

Defaults: `postgres://wallet:wallet@localhost:5432/wallet_test` and `redis://localhost:6379/15`. Override with `TEST_DATABASE_URL` / `TEST_REDIS_URL`. Each test file drops and recreates the `public` schema, re-runs all migrations and flushes its Redis DB, so files run serially (`fileParallelism: false`). **Never point these at a database you care about.**

| File | Covers |
| --- | --- |
| `unit.test.ts` | money formatting, RFC 6238 TOTP vectors, scrypt, envelope encryption (round trip, tamper, wrong key), biometric key normalization/verification, IDV status mapping, CSV injection escaping |
| `auth.test.ts` | OTP happy path, hashing, single use, 3-attempt lockout, expiry, rate limit; biometric challenge-response, replay, wrong key, no enumeration, device mismatch; 180s sliding TTL, idle expiry, logout, forged tokens; view-only profile |
| `kyc.test.ts` | Add Cash KYC gate, IDV link token, webhook unlock (tier, name, wallet, audit), no downgrade, rejection, `/kyc/sync`; webhook signature: missing, wrong key, tampered body, stale |
| `ledger.test.ts` | cash-in pending → settled, idempotent retries & key reuse, declines, velocity limits, encrypted tokens; P2P legs/balances, insufficient funds, **20 concurrent sends from a $100 wallet → exactly 10 succeed**, **30 opposing concurrent transfers without deadlock**, concurrent same-key; cash-out reversal, structuring flag, ACH return clawback/shortfall; DB-level append-only, unbalanced-commit and non-negative guarantees; reconciliation |
| `admin.test.ts` | password + TOTP login, RBAC per role, freeze revokes sessions and blocks payments, KYC review, trace inspector content + `ADMIN_VIEW_TX`, search audit, reconciliation, flag resolution, signed CSV export, admin idle expiry |

### Helpers (`test/helpers.ts`)

- `setupTestEnv()` → `{ c, app, plaid, sms }`: container with `MockPlaidGateway` and `ConsoleSmsSender`, plus an Express app for supertest.
- `signUp(env)` runs OTP + biometric enrollment with a real RSA-2048 key (same format as `react-native-biometrics`).
- `passKyc(env, user, status)` completes mock IDV and delivers a **correctly signed** webhook.
- `linkBank`, `fundWallet` (cash-in + `settled` event), `verifiedFundedUser(env, cents, handle?)`.
- `sendPlaidWebhook(env, body)` signs like Plaid does; `plaidWebhookJwt` lets you forge bad ones.

Write new money tests to end with `expect((await env.c.admin.reconciliation()).ok).toBe(true)`.

## Admin dashboard

`npm run build -w apps/admin` compiles and typechecks every page. There are no UI tests yet; the API it calls is covered above.

## Mobile

```bash
cd apps/mobile
npm run typecheck
npm test                      # Jest (jest-expo preset)
npx expo export --platform ios --output-dir /tmp/bundle   # proves the JS bundle builds
```

Biometric and Plaid flows need a device or simulator; see [Mobile app](Mobile-App.md).

## CI

`.github/workflows/ci.yml` runs on every push and pull request: API typecheck + full test suite against Postgres 16 and Redis 7 service containers, admin production build, and mobile typecheck + Jest.
