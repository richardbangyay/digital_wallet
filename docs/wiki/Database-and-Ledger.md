# Database & ledger

## Schema

`migrations/001_init.sql` is the specification's schema, verbatim. `migrations/002_hardening.sql` adds what the spec's own code and rules rely on. Never edit an applied migration; add `003_….sql`.

| Table | Purpose | Mutability |
| --- | --- | --- |
| `users` | phone, handle, legal name (from KYC), `tier`, `kyc_status` | mutable (`updated_at` maintained by trigger) |
| `user_devices` | device id + PEM public key from Secure Enclave / Keystore | mutable (`is_active`, `last_authenticated_at`) |
| `otp_verifications` | HMAC of the OTP, attempts, expiry, consumed | mutable |
| `plaid_items` | linked bank accounts; `encrypted_access_token` is an envelope | mutable (`status`) |
| `ledger_accounts` | one `USER_WALLET` per user + one of each system account; `cached_balance_cents` | balance updated only by the ledger service |
| `transactions` | business events with `idempotency_key`, status, Plaid transfer id, IP, device | `status`/`settled_at`/`plaid_transfer_id`/`failure_reason` only |
| `ledger_entries` | the double-entry lines | **append-only** (trigger blocks UPDATE/DELETE/TRUNCATE) |
| `audit_logs` | immutable compliance + admin audit trail | **append-only** (same trigger) |
| `compliance_flags` | AML/velocity alerts for review (002) | status/review fields |
| `admin_users` | dashboard operators, role, scrypt hash, encrypted TOTP secret (002) | mutable |
| `plaid_sync_state` | `/transfer/event/sync` cursor (002) | mutable |
| `schema_migrations` | applied migrations | runner-managed |

Additions in 002: unique wallet per user and one row per system account; seeded `SYSTEM_CLEARING_ACH` and `SYSTEM_FEE_REVENUE`; `REVERSAL` transaction type plus `reverses_transaction_id`, `plaid_item_id`, `failure_reason`; indexes for history and admin search; the append-only and balance triggers below.

## Double-entry rules

Conventions: **DEBIT decreases** an account's balance and **CREDIT increases** it, so `cached_balance_cents = Σcredits − Σdebits` for every account, and the sum of all accounts' balances is always 0.

| Movement | DEBIT (money leaves) | CREDIT (money arrives) | When |
| --- | --- | --- | --- |
| Cash-in | `SYSTEM_CLEARING_ACH` | user `USER_WALLET` | when Plaid reports `settled` (or `funds_available`) |
| P2P | sender wallet | recipient wallet | immediately |
| Cash-out | user wallet | `SYSTEM_CLEARING_ACH` | immediately on request (funds are held while ACH is in flight) |
| Reversal | original credit account | original debit account | ACH failed/returned, declined cash-out |

The ACH clearing account is negative when the platform has credited users for money it has pulled from banks; in production it is reconciled against the FBO/sponsor-bank account.

## Invariants and who enforces them

| Invariant | App | Database |
| --- | --- | --- |
| Amounts are positive integers | zod (`int().positive()`) | `CHECK (amount_cents > 0)` |
| A transaction's legs balance | `postLegs` writes both legs together | deferred constraint trigger `ledger_entries_balanced` raises at COMMIT |
| User wallets never go negative | `INSUFFICIENT_FUNDS` check on the locked row | `CHECK non_negative_user_wallet` |
| Ledger and audit history never change | no code path updates them | `forbid_mutation()` trigger on UPDATE/DELETE/TRUNCATE |
| No double charge on retry | `insertTransaction` returns the original on a repeated key | `UNIQUE (idempotency_key)` |
| No double-spend under concurrency | per-user advisory lock + `SELECT … FOR UPDATE` | row locks |
| No deadlocks between opposing transfers | accounts always locked in ascending UUID order | n/a |

Idempotency keys are stored as `<userId>:<client key>` so one user can never collide with (or probe) another user's keys. Reusing a key for a *different* payment returns `409 IDEMPOTENCY_KEY_REUSED`.

## Using the ledger service

```ts
await db.transaction(async (client) => {
  await lockUser(client, userId);                       // serialize this user's money movements
  await enforceLimits(client, userId, 'p2p', amount);   // rolling 24h / 30d limits
  const { tx, replayed } = await ledger.insertTransaction(client, { idempotencyKey, txType: 'P2P_TRANSFER', amountCents: amount, senderUserId, recipientUserId });
  if (replayed) return tx;
  await ledger.postLegs(client, tx.id, fromWalletId, toWalletId, amount);
  await ledger.markPosted(client, tx.id, true);
  await writeAudit(client, { … });
});
```

`executeDoubleEntryTransfer(params)` is the spec's one-call version (used by the seed script). `postPending` posts legs for an existing PENDING transaction (ACH settlement). `reverse(client, txId, reason)` writes a `REVERSAL` transaction with flipped legs and marks the original `REVERSED`.

## Reconciliation

`AdminService.reconciliation()` (dashboard banner, `GET /admin/reconciliation`) checks:

1. Σ DEBIT amounts = Σ CREDIT amounts across `ledger_entries` (the spec's "0 discrepancy" check)
2. no individual transaction is unbalanced
3. every account's `cached_balance_cents` equals its entries (`Σcredits − Σdebits`)
4. the sum of all cached balances is 0

`ok: false` turns the dashboard banner red and lists offenders. Every integration test file that moves money asserts `ok: true` at the end.

## Adding a migration

1. Create `apps/api/migrations/003_what_it_does.sql` (files run in name order, each in its own transaction).
2. `ALTER TYPE … ADD VALUE` cannot be used in the same migration that first uses the new value.
3. Never relax the append-only triggers. If historical data needs correcting, write a compensating transaction.
4. Run `npm run migrate`, then `npm test` (tests rebuild the schema from all migrations on every run).
