# PulseWallet

A P2P digital wallet that combines Venmo-style payments with GCash-style mobile-first onboarding, built around:

- an **ACID double-entry ledger** in PostgreSQL (integer cents, append-only lines, DB-enforced balance and immutability),
- **server-enforced 3-minute idle logoff** (Redis sliding TTL),
- **hardware-backed biometric login** (Secure Enclave / Android Keystore challenge-response),
- **tiered KYC gating and ACH funding via Plaid** (Identity Verification, Auth, Transfer),
- an **admin audit dashboard** with RBAC, a transaction trace inspector, ledger reconciliation and signed compliance exports.

| App | Stack | Path |
| --- | --- | --- |
| API & webhooks | Node.js 22, Express 5, TypeScript, PostgreSQL 16, Redis | [`apps/api`](apps/api) |
| Admin dashboard | Next.js 15, React 19, Tailwind 4 | [`apps/admin`](apps/admin) |
| Mobile app | React Native 0.88 (Expo SDK 58 dev client), TypeScript | [`apps/mobile`](apps/mobile) |

## Quick start

Everything in Docker, one command ([details](docs/wiki/Getting-Started.md#option-a-docker-one-command)):

```bash
docker compose up --build           # admin dashboard: http://localhost:3001
                                    # sign in: admin@pulsewallet.local / pulsewallet-dev-admin / code 000000
```

Or run the apps with npm for hot reload (needs Postgres on :5432 and Redis on :6379):

```bash
npm install
POSTGRES_PORT=5432 REDIS_PORT=6379 docker compose up -d postgres redis   # or use local installs
cp apps/api/.env.example apps/api/.env
npm run dev-setup                   # migrations, demo users and the test admin
npm run dev:api                     # http://localhost:4000
npm run dev:admin                   # http://localhost:3000, sign in: admin@pulsewallet.local / pulsewallet-dev-admin / code 000000
npm test                            # API test suite (real Postgres + Redis)
```

Then see the **[developer wiki](docs/wiki/Home.md)**: [Getting started](docs/wiki/Getting-Started.md) walks the full sign-up → KYC → cash-in → P2P flow locally with mock Plaid, no credentials needed.

## Status

This is a complete, tested codebase for the specified product, but it is **not production-ready until the items in [Security & compliance → Must-do before production](docs/wiki/Security-and-Compliance.md#must-do-before-production) are done**, notably the money-transmission licence / sponsor bank, certificate pinning, WebAuthn for admins, and KMS.
