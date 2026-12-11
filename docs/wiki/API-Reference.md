# API reference

Base URL: `http://localhost:4000` in development. JSON in, JSON out. Amounts are integer **cents**.

**Auth columns:** `—` public; `user` needs `Authorization: Bearer <accessToken>` from OTP or biometric login (and slides the 180s idle window); `admin` needs an admin token; roles in brackets. **Idem** = requires an `Idempotency-Key` header (8-64 chars of `A-Za-z0-9_-:.`, a UUID is ideal).

## Errors

Every error is `{ "error": "MACHINE_CODE", "message": "human text", "details": … }`. Branch on `error`, never on `message`.

| Status | Typical codes |
| --- | --- |
| 400 | `VALIDATION_ERROR` (zod `details`), `INVALID_JSON`, `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_PUBLIC_KEY`, `CANNOT_PAY_SELF` |
| 401 | `UNAUTHORIZED`, `INVALID_TOKEN`, `SESSION_EXPIRED`, `OTP_INVALID`, `OTP_EXPIRED`, `OTP_LOCKED`, `CHALLENGE_EXPIRED`, `BIOMETRIC_VERIFICATION_FAILED`, `DEVICE_MISMATCH`, `INVALID_CREDENTIALS`, `WEBHOOK_*` |
| 403 | `KYC_REQUIRED`, `KYC_REJECTED`, `KYC_IN_REVIEW`, `ACCOUNT_SUSPENDED`, `WALLET_NOT_PROVISIONED`, `FORBIDDEN` (RBAC) |
| 404 | `NOT_FOUND`, `RECIPIENT_NOT_FOUND`, `BANK_ACCOUNT_NOT_FOUND`, `TRANSACTION_NOT_FOUND`, `USER_NOT_FOUND` |
| 409 | `IDEMPOTENCY_KEY_REUSED`, `HANDLE_OR_EMAIL_TAKEN`, `ALREADY_FROZEN`, `NOT_FROZEN`, `KYC_NOT_IN_REVIEW` |
| 422 | `INSUFFICIENT_FUNDS`, `VELOCITY_LIMIT_EXCEEDED` (`details.window`, `limitCents`, `usedCents`), `AMOUNT_OUT_OF_RANGE`, `BALANCE_LIMIT_EXCEEDED`, `TRANSFER_DECLINED`, `RECIPIENT_CANNOT_RECEIVE` |
| 429 | `RATE_LIMITED`, `OTP_RATE_LIMITED`, `LOGIN_RATE_LIMITED` |
| 502 | `BANK_TRANSFER_UNAVAILABLE` (Plaid unreachable; no money moved / balance restored) |

## Auth

| Method & path | Auth | Body | Returns |
| --- | --- | --- | --- |
| `POST /auth/otp/request` | — | `{ phoneE164 }` | `202 { sent, expiresInSeconds }` |
| `POST /auth/otp/verify` | — | `{ phoneE164, code, deviceId }` | `{ accessToken, sessionId, idleTimeoutSeconds, isNewUser, biometricEnrollmentRequired, user }` |
| `POST /auth/biometrics/enroll` | user | `{ deviceId, platform: IOS\|ANDROID, publicKey }` | `201 { deviceRecordId, platform }` |
| `POST /auth/biometrics/challenge` | — | `{ phoneE164, deviceId }` | `{ challenge, expiresInSeconds }` |
| `POST /auth/biometrics/verify` | — | `{ phoneE164, deviceId, signature }` (base64) | `{ accessToken, sessionId, idleTimeoutSeconds }` |
| `POST /auth/logout` | user | — | `204` |

## Profile

| Method & path | Auth | Body | Returns |
| --- | --- | --- | --- |
| `GET /me` | user | — | user |
| `PATCH /me` | user | `{ handle?, email? }` | user |
| `GET /me/devices` | user | — | enrolled devices |

## Wallet

| Method & path | Auth | Body / query | Returns |
| --- | --- | --- | --- |
| `GET /wallet` | user | — | `{ tier, kycStatus, canMoveMoney, balanceCents, currency }` |
| `GET /wallet/fees-limits` | user | — | `{ fees, limits, currency }` |
| `GET /wallet/transactions` | user | `?limit=25&before=<ISO date>` | `{ items[], nextCursor }`; counterparties by handle/name only |
| `POST /wallet/cash-in/link-token` | user | — | `{ flow: KYC_REQUIRED\|FUND_WALLET, link_token }` |
| `POST /wallet/kyc/sync` | user | — | `{ kycStatus, tier }` |
| `POST /wallet/plaid/exchange-token` | user (Tier 1) | `{ publicToken, accountId, institutionName? }` | `201 { id, institutionName, mask, status }` |
| `GET /wallet/bank-accounts` | user | — | linked accounts (mask only) |
| `POST /wallet/cash-in` | user (Tier 1), Idem | `{ plaidItemId, amountCents }` | `202` transaction (`PENDING`) |
| `POST /wallet/cash-out` | user (Tier 1), Idem | `{ plaidItemId, amountCents }` | `202` transaction (`POSTED`, `settledAt` null until ACH settles) |
| `POST /wallet/p2p` | user (Tier 1), Idem | `{ recipient: "@handle"\|"+1…", amountCents, note? }` | `201` transaction + `counterparty` |

Replaying a money request with the same `Idempotency-Key` and the same body returns the original transaction without moving money again.

## Webhooks

| Method & path | Auth | Notes |
| --- | --- | --- |
| `POST /webhooks/plaid` | `Plaid-Verification` JWT | handles `IDENTITY_VERIFICATION/STATUS_UPDATED` and `TRANSFER/TRANSFER_EVENTS_UPDATE`; other types are audited and ignored |

## Admin

| Method & path | Role | Notes |
| --- | --- | --- |
| `POST /admin/auth/login` | — | `{ email, password, totpCode }` → `{ accessToken, admin, idleTimeoutSeconds }` |
| `POST /admin/auth/logout` | any | |
| `GET /admin/me` | any | `{ id, sessionId, role }` |
| `GET /admin/overview` | any | headline counts |
| `GET /admin/reconciliation` | any | see [Database & ledger](Database-and-Ledger.md#reconciliation) |
| `GET /admin/transactions` | any | `?from&to&page&txType&status&userId&q`; spec audit query; audits `ADMIN_SEARCH_TX` |
| `GET /admin/transactions/:id` | any | trace inspector; audits `ADMIN_VIEW_TX` |
| `GET /admin/users` | any | `?q=` phone/handle/email/name/id; audits `ADMIN_SEARCH_USER` |
| `GET /admin/users/:id` | any | audits `ADMIN_VIEW_USER` |
| `GET /admin/flags` | any | `?status=OPEN\|CLEARED\|ESCALATED` |
| `GET /admin/audit-logs` | any | `?entityType&entityId&actorId&action&page`; audits `ADMIN_VIEW_AUDIT_LOG` |
| `GET /admin/exports/transactions` | any | `?from&to&format=csv\|json&txType&tier&minAmountCents`; `X-Export-Signature: hmac-sha256=<hex>`; audits `ADMIN_EXPORT_TRANSACTIONS` with the file's SHA-256 |
| `POST /admin/users/:id/freeze` | COMPLIANCE_OPS | `{ reason }`; revokes all user sessions |
| `POST /admin/users/:id/unfreeze` | COMPLIANCE_OPS | `{ reason }` |
| `POST /admin/users/:id/kyc-review` | COMPLIANCE_OPS | `{ decision: APPROVED\|REJECTED, reason }`, only from `NEEDS_REVIEW` |
| `POST /admin/flags/:id/resolve` | COMPLIANCE_OPS | `{ status: CLEARED\|ESCALATED, note }` |
| `POST /admin/admins` | SUPER_ADMIN | `{ email, password, role }` → TOTP secret shown once |

SUPER_ADMIN passes every role check.

## Dev-only (mock mode)

Mounted only when `PLAID_MODE=mock` and `NODE_ENV != production`.

| Method & path | Body | Purpose |
| --- | --- | --- |
| `GET /dev/sms/:phone` | — | last SMS sent to that phone (read OTPs) |
| `POST /dev/plaid/idv` | `{ userId, status: success\|failed\|pending_review }` | finish IDV and deliver the webhook internally |
| `POST /dev/plaid/transfer-event` | `{ transferId, eventType, failureReason? }` | emit an ACH event and process it |

## Adding an endpoint

1. Put the logic in a service under `src/services` (take a `PoolClient` if it must join a transaction).
2. Add a thin route in `src/routes/*`: parse input with zod, call the service, return JSON. Throw `AppError` helpers (`badRequest`, `forbidden`, …) for expected failures.
3. Money-moving? Require `requireIdempotencyKey(req)`, take `lockUser`, call `enforceLimits`, post through `LedgerService`, write an audit row in the same transaction.
4. Add an integration test in `apps/api/test/` and a row to this page.
