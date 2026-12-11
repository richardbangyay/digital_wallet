# Architecture

## System overview

```mermaid
flowchart LR
  subgraph Device
    M[Mobile app<br/>React Native / Expo]
    SE[(Secure Enclave /<br/>Android Keystore)]
    M <--> SE
  end
  subgraph Internal network / VPN
    A[Admin dashboard<br/>Next.js]
  end
  API[PulseWallet API<br/>Node.js + Express 5]
  PG[(PostgreSQL 16<br/>ledger + audit)]
  RO[(Read replica<br/>optional)]
  R[(Redis<br/>sessions, nonces,<br/>rate limits)]
  P[Plaid<br/>IDV, Auth, Transfer]
  T[Twilio<br/>SMS / Verify]
  KMS[AWS KMS<br/>envelope keys]

  M -- HTTPS JSON --> API
  A -- server-side fetch,<br/>admin bearer token --> API
  API --> PG
  API -. admin reads .-> RO
  API --> R
  API --> P
  P -- webhooks (signed JWT) --> API
  API --> T
  API --> KMS
```

| Layer | Tech | Where |
| --- | --- | --- |
| Mobile client | React Native 0.88 via Expo SDK 58 (dev client), TypeScript | `apps/mobile` |
| API & webhooks | Node.js 22, Express 5, TypeScript, `pg`, `ioredis`, `plaid`, `twilio`, `zod` | `apps/api` |
| Primary DB | PostgreSQL 16 | `apps/api/migrations` |
| Sessions / rate limits | Redis 7 | `apps/api/src/services/sessionService.ts`, `rateLimiter.ts` |
| KYC & bank funding | Plaid Identity Verification, Auth, Transfer | `apps/api/src/services/plaidGateway.ts` |
| OTP delivery | Twilio Programmable SMS or Twilio Verify | `apps/api/src/services/otpService.ts`, `smsSender.ts` |
| Admin dashboard | Next.js 15 (App Router, server components) + Tailwind 4 | `apps/admin` |

## API internals

```
src/
  index.ts            process entry: load config, build container, listen, graceful shutdown
  app.ts              Express app: helmet, CORS, routes, error handler
  config.ts           zod-validated environment (refuses unsafe settings in production)
  container.ts        wires every service once (dependency injection by hand; tests swap in fakes)
  types.d.ts          req.user / req.admin typings
  lib/                db (pool + transaction helper), redis, errors (AppError), logger (pino, redaction), money, phone
  middleware/         sessionGuard (180s sliding Redis TTL), adminGuard (+ RBAC), idempotency header
  routes/             thin HTTP layer: parse with zod, call a service, return JSON
    auth.ts  me.ts  wallet.ts  webhooks.ts  admin.ts  dev.ts (mock-mode only)
  services/           all business logic
    ledgerService       double-entry posting, idempotent inserts, reversals          -> Database & ledger
    walletService       cash-in, cash-out, P2P, ACH settlement state machine, AML flags
    velocityService     per-user advisory lock + rolling 24h/30d limits
    kycService          Add Cash KYC gate, IDV webhook unlock, wallet provisioning
    authService         OTP verify -> user + session, biometric enroll/challenge/verify
    otpService          6-digit codes, HMAC-hashed, 5 min TTL, 3 attempts
    biometricService    SPKI key normalization, signature verification, single-use nonces
    sessionService      JWT + Redis session (idle TTL, revoke-all)
    plaidGateway        interface + Live (Plaid SDK) + Mock (in-memory) implementations
    plaidWebhookVerifier  Plaid-Verification JWT (ES256, kid, iat, body SHA-256)
    envelopeCrypto      AES-256-GCM data keys wrapped by KMS / local master key
    adminAuthService    scrypt passwords, RFC 6238 TOTP, admin sessions
    adminService        audit queries, trace inspector, reconciliation, exports, freeze/KYC review
    auditService        append-only audit_logs writer
    limits.ts           fee schedule, tier limits, AML thresholds (single source of truth)
  scripts/            migrate, seed, createAdmin
```

**Rules of thumb**

- Routes never touch SQL that moves money; they call a service.
- Anything that changes balances runs inside `db.transaction(...)` and goes through `LedgerService.postLegs`.
- Every state change a regulator would care about writes an `audit_logs` row *in the same DB transaction* (`writeAudit(client, …)`).
- External calls (Plaid, Twilio) never happen while holding ledger row locks. The pattern is: record intent (PENDING) → commit → call the provider → record the outcome.

## Request lifecycle (P2P payment)

```mermaid
sequenceDiagram
  participant App
  participant API
  participant Redis
  participant PG as Postgres
  App->>API: POST /wallet/p2p (Bearer JWT, Idempotency-Key)
  API->>Redis: EXPIRE session:<sid> 180  (0 = expired -> 401 SESSION_EXPIRED)
  API->>PG: BEGIN
  API->>PG: pg_advisory_xact_lock(user)          -- serialize this user's money movements
  API->>PG: velocity sums (24h / 30d)
  API->>PG: INSERT transactions ... ON CONFLICT (idempotency_key) DO NOTHING
  API->>PG: SELECT ledger_accounts ... ORDER BY id FOR UPDATE  -- both wallets, sorted
  API->>PG: INSERT 2 ledger_entries; UPDATE 2 cached balances
  API->>PG: UPDATE transactions SET status='POSTED'; INSERT audit_logs
  API->>PG: COMMIT  (deferred trigger re-checks debits = credits)
  API-->>App: 201 { status: POSTED, ... }
```

## Mock vs live integrations

`PlaidGateway` is an interface with two implementations. `PLAID_MODE=mock` (default in dev, required by tests) uses `MockPlaidGateway`: link tokens are fake, IDV completes with a configurable outcome, transfers emit events you trigger via `/dev/plaid/transfer-event`, and webhook JWTs are signed with an in-memory EC key so signature verification is exercised for real. `PLAID_MODE=live` uses the official `plaid` SDK (`plaid/legacy` entry point, matching the spec's `PlaidApi` code). The config loader refuses `mock` in production.

The same pattern applies to SMS (`ConsoleSmsSender` vs `TwilioSmsSender`) and key management (`LocalKeyProvider` vs `AwsKmsKeyProvider`).
