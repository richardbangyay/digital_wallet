# Decisions & deviations

Where the specification left a choice open, or where following it literally would have caused a bug, this is what the implementation does and why.

| Topic | Spec says | Implementation | Why |
| --- | --- | --- | --- |
| Backend framework | "NestJS / Express + TypeScript" | Express 5 + TypeScript, hand-wired DI container | the spec's code samples are Express; Express 5 forwards async errors natively; small surface |
| Product name | code samples use "PulseWallet" | PulseWallet | taken from the spec |
| Plaid SDK | `PlaidApi` from `plaid` | `plaid/legacy` entry point of `plaid@52` | v51+ moved the classic `PlaidApi` client to `plaid/legacy`; the API is identical to the spec |
| Plaid RN SDK | `create()` / `open()` | v13 `createPlaidLinkSession` / `createPlaidIdentityVerificationSession` → `session.open()` | v13 removed `create/open`; same flow |
| Mobile toolchain | React Native (TypeScript) | React Native via Expo SDK 58 dev client + prebuild | still React Native with native modules (biometrics, Plaid); Expo removes native project upkeep |
| OTP | backend dispatches code; also "Twilio Verify" | both: `OTP_PROVIDER=local` (hash in `otp_verifications`, send via Twilio SMS) or `twilio-verify` | spec mentions both; local mode keeps the spec's table semantics; Verify mode keeps our attempt/expiry tracking |
| Balance check | `cached_balance_cents < amountCents` | `BigInt` comparison | `pg` returns BIGINT as a string; string-vs-number comparison is wrong |
| Lock ordering | sort ids in JS, `ORDER BY id FOR UPDATE` | `ORDER BY id FOR UPDATE` in SQL | one ordering source, matches Postgres' UUID ordering |
| Wallet provisioning | `INSERT … ON CONFLICT DO NOTHING` | plus a partial unique index on `(user_id, account_type)` | without a unique index, `ON CONFLICT` never fires and duplicate wallets are possible |
| KYC webhook SQL | `$1 = 'APPROVED'` | `$1::kyc_status_enum` casts | Postgres can't infer one type for a parameter used as both enum and text |
| Cash-in timing | spec's transfer function posts immediately | cash-in recorded `PENDING`, ledger posted on Plaid `settled` | crediting before ACH settles is a fraud vector; the spec says the user "initiates a cash-in transfer" |
| Cash-out timing | type exists, flow unspecified | wallet debited immediately into ACH clearing; reversed on decline/failure/return | prevents spending in-flight money twice |
| Corrections | ledger is append-only | `REVERSAL` transaction type + `reverses_transaction_id` | keeps the original lines untouched and auditable |
| Who is sender on cash-in | unspecified | `recipient_user_id` = user for CASH_IN, `sender_user_id` = user for CASH_OUT/P2P | history and velocity queries read naturally |
| Idempotency key scope | globally unique column | stored as `<userId>:<clientKey>` | users can't collide with or probe each other's keys |
| Velocity limits | "e.g. max $1,000/day for new TIER_1" | $1,000 / 24h and $5,000 / 30 days per direction; $10,000 max balance; pending counts | spec example plus conservative defaults; edit `limits.ts` |
| Fees | "view fees/limits" | all fees $0, schedule exposed via `/wallet/fees-limits`; `SYSTEM_FEE_REVENUE` account exists | no fee schedule was given |
| Admin MFA | WebAuthn/TOTP | TOTP (RFC 6238) | WebAuthn needs an RP domain and browser ceremony; listed as a production follow-up |
| Compliance exports | CSV/JSON/Signed PDF | CSV/JSON with HMAC-SHA256 signature header | PDF signing needs a document-signing key/provider decision |
| Read replicas | admin reads from replicas | optional `ADMIN_READ_DATABASE_URL` | works with or without a replica |
| Admin "drawer" | clicking a transaction expands | rows expand inline to show legs; full trace on its own page | a page is linkable and produces exactly one `ADMIN_VIEW_TX` per open |
| Admin accounts table | not in spec | `admin_users` (role, scrypt hash, encrypted TOTP secret) | needed for RBAC |
| AML flag storage | "flag … for admin review" | `compliance_flags` table | gives review state (OPEN/CLEARED/ESCALATED) and reviewer |
| Device id | `deviceId` in API calls | random per-install id in SecureStore (`THIS_DEVICE_ONLY`) | stable, not restorable to another phone from backup |
