# PulseWallet developer wiki

PulseWallet is a P2P digital wallet: Venmo-style payments between users, with GCash-style mobile-first onboarding. This wiki is for engineers working on the codebase. Start with **Getting started**, then read **Architecture**.

| Page | Read it when you want to… |
| --- | --- |
| [Getting started](Getting-Started.md) | install, run the whole stack locally, and click through the sign-up and money flows without any third-party credentials |
| [Architecture](Architecture.md) | understand the three apps, how a request flows, and where each concern lives |
| [Database & ledger](Database-and-Ledger.md) | touch money: the schema, the double-entry rules, reversals, reconciliation, adding a migration |
| [Auth & sessions](Auth-and-Sessions.md) | work on OTP sign-up, biometric login, the 3-minute auto-logoff, or admin login |
| [Onboarding, KYC & funding](Onboarding-KYC-and-Funding.md) | work on tiers, Plaid Identity Verification, bank linking, ACH cash-in/out and webhooks |
| [API reference](API-Reference.md) | call or add an endpoint |
| [Admin dashboard](Admin-Dashboard.md) | work on the compliance/audit web app and RBAC |
| [Mobile app](Mobile-App.md) | work on the React Native app |
| [Testing](Testing.md) | run or write tests |
| [Configuration](Configuration.md) | look up an environment variable |
| [Security & compliance](Security-and-Compliance.md) | check which controls exist and what must happen before production |
| [Decisions & deviations](Decisions-and-Deviations.md) | understand where the implementation chose a default the spec left open |

## Repository layout

```
apps/
  api/        Node.js + TypeScript (Express 5) API: auth, wallet, ledger, Plaid, webhooks, admin endpoints
    migrations/   forward-only SQL migrations (001 = spec schema verbatim, 002 = hardening)
    src/          app code (see Architecture)
    test/         Vitest unit + integration tests (real Postgres + Redis)
  admin/      Next.js 15 + Tailwind admin audit dashboard (server-rendered, RBAC via the API)
  mobile/     React Native (Expo dev client) app for iOS and Android
docs/wiki/    this wiki
infra/        local infra helpers (Postgres init script)
docker-compose.yml   one-command local stack: Postgres 16, Redis, API, admin dashboard
```

`apps/api` and `apps/admin` are npm workspaces of the root `package.json`. `apps/mobile` is installed separately (`cd apps/mobile && npm install`) because React Native's Metro bundler does not play well with hoisted workspace dependencies.

## Glossary

- **Minor units / cents**: every amount is an integer number of cents (`BIGINT` in Postgres, `number` in JSON). Never floats.
- **Tier**: `TIER_0_UNVERIFIED` (view-only), `TIER_1_VERIFIED` (can hold and move money), `SUSPENDED` (frozen by compliance).
- **KYC status**: `NOT_STARTED → PENDING → APPROVED | REJECTED | NEEDS_REVIEW`, driven by Plaid Identity Verification.
- **Transaction**: a business event (`CASH_IN`, `P2P_TRANSFER`, `CASH_OUT`, `REVERSAL`, …) in `transactions`.
- **Ledger entry / leg**: one immutable `DEBIT` or `CREDIT` line in `ledger_entries`. Every posted transaction has exactly one of each, for the same amount.
- **ACH clearing account**: the system ledger account that represents money in flight to or from banks.
- **Idempotency key**: a client-generated key (`Idempotency-Key` header) that makes retrying a money request safe.
