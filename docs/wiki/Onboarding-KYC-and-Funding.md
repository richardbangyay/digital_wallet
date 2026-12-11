# Onboarding, KYC & funding

## Tier state machine

```mermaid
stateDiagram-v2
  [*] --> TIER_0_UNVERIFIED: OTP verified (kyc NOT_STARTED)
  TIER_0_UNVERIFIED --> TIER_0_UNVERIFIED: Add Cash -> IDV link token (kyc PENDING)
  TIER_0_UNVERIFIED --> TIER_1_VERIFIED: IDV success webhook (kyc APPROVED, wallet provisioned)
  TIER_0_UNVERIFIED --> TIER_0_UNVERIFIED: IDV failed (kyc REJECTED) / pending_review (kyc NEEDS_REVIEW)
  TIER_0_UNVERIFIED --> TIER_1_VERIFIED: compliance approves NEEDS_REVIEW
  TIER_1_VERIFIED --> SUSPENDED: admin freeze
  TIER_0_UNVERIFIED --> SUSPENDED: admin freeze
  SUSPENDED --> TIER_1_VERIFIED: unfreeze (kyc APPROVED)
  SUSPENDED --> TIER_0_UNVERIFIED: unfreeze (otherwise)
```

What each tier can do:

| | TIER_0_UNVERIFIED | TIER_1_VERIFIED | SUSPENDED |
| --- | --- | --- | --- |
| Log in, see $0.00 dashboard, edit handle/email, view fees & limits | yes | yes | no (sessions revoked; login refused) |
| Start KYC (Add Cash) | yes | n/a | no |
| Link bank, cash in/out, send, receive | no (`KYC_REQUIRED`) | yes | no (`ACCOUNT_SUSPENDED`) |

## Add Cash (spec step 5)

`POST /wallet/cash-in/link-token` decides which Plaid flow the app opens:

- **Step A: KYC gate.** If `kyc_status != APPROVED`, returns `{ flow: 'KYC_REQUIRED', link_token }` for Plaid **Identity Verification** (template `PLAID_IDV_TEMPLATE_ID`) and moves `NOT_STARTED → PENDING`. `REJECTED` and `NEEDS_REVIEW` users are refused with a clear error.
- **Step B: webhook unlock.** Plaid sends `IDENTITY_VERIFICATION / STATUS_UPDATED`. We verify the webhook signature, then **re-fetch** the IDV from Plaid (`/identity_verification/get`); the webhook body is never trusted. `success → APPROVED` upgrades to `TIER_1_VERIFIED`, copies the legal name, provisions the `USER_WALLET` ledger account, and audits `PLAID_KYC_APPROVED`, all in one DB transaction. A final decision is never downgraded by a late or replayed event. The app also calls `POST /wallet/kyc/sync` when Link closes, in case the webhook is slow.
- **Step C: bank link and funding.** Once approved, the same endpoint returns `{ flow: 'FUND_WALLET', link_token }` for Plaid Link with `auth` + `transfer`. The app sends the `public_token` to `POST /wallet/plaid/exchange-token`; the access token is envelope-encrypted before it touches the database.

## ACH cash-in

```mermaid
sequenceDiagram
  participant App
  participant API
  participant PG as Postgres
  participant Plaid
  App->>API: POST /wallet/cash-in {plaidItemId, amountCents} + Idempotency-Key
  API->>PG: lock user, check limits, INSERT tx PENDING (commit)
  API->>Plaid: /transfer/authorization/create (debit)
  alt declined
    API->>PG: tx FAILED
    API-->>App: 422 TRANSFER_DECLINED
  else approved
    API->>Plaid: /transfer/create
    API->>PG: save plaid_transfer_id
    API-->>App: 202 PENDING (balance unchanged)
  end
  Plaid-->>API: webhook TRANSFER_EVENTS_UPDATE
  API->>Plaid: /transfer/event/sync (after_id = cursor)
  API->>PG: per event, in one tx: apply + advance cursor
  Note over API,PG: settled -> DEBIT ACH clearing / CREDIT wallet, POSTED
```

## Settlement state machine (`WalletService.applyTransferEvent`)

| Tx type | Event | Current status | Effect |
| --- | --- | --- | --- |
| CASH_IN | `settled`, `funds_available` | PENDING | post legs (clearing → wallet), `POSTED`, `settled_at` |
| CASH_IN | `failed`, `cancelled`, `returned` | PENDING | `FAILED` with reason |
| CASH_IN | `returned` | POSTED | REVERSAL (wallet → clearing). If the user already spent the money, the wallet cannot go negative, so an `ACH_RETURN_SHORTFALL` compliance flag is raised instead |
| CASH_OUT | `settled` | POSTED | `settled_at` |
| CASH_OUT | `failed`, `cancelled`, `returned` | POSTED | REVERSAL (clearing → wallet): the user gets the money back |
| any | `pending`, `posted`, other | any | no-op |

Events are processed exactly once: the cursor (`plaid_sync_state.transfer_events_after_id`) advances in the same DB transaction that applies the event, under an advisory lock, so concurrent webhook deliveries or retries are safe.

## Cash-out

The wallet is debited **immediately** (wallet → ACH clearing) so the same money can't be sent elsewhere while the ACH credit is in flight. If Plaid declines or errors, the debit is reversed before the API responds. Later `failed` or `returned` events also reverse it.

## Limits and AML

Defined once in `src/services/limits.ts` and shown to users via `GET /wallet/fees-limits`:

- TIER_1: cash-in, cash-out and P2P each limited to **$1,000 per rolling 24h** and **$5,000 per rolling 30 days**; per-transaction min/max; $10,000 max wallet balance (enforced on P2P credit).
- PENDING transactions count toward limits, so a user can't queue several cash-ins before the first settles.
- AML flags (non-blocking, reviewed in the dashboard): `RAPID_CASH_IN_CASH_OUT` (cash-out ≥ 80% of the last 24h of cash-ins, min $100), `LARGE_CASH_IN` (≥ $3,000), `ACH_RETURN_SHORTFALL`.

## Webhook security

`POST /webhooks/plaid` reads the raw body (mounted before the JSON parser) and, unless `PLAID_WEBHOOK_VERIFICATION=off` (forbidden in production), verifies the `Plaid-Verification` header: ES256 JWT, `kid` resolved via `/webhook_verification_key/get` (cached), `iat` within 5 minutes, and `request_body_sha256` equal to the SHA-256 of the exact bytes received.
