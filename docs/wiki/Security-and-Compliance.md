# Security & compliance

## Controls in the code today

| Control (spec reference) | Implementation |
| --- | --- |
| ACID double-entry ledger, integer cents (§2) | `LedgerService`; BIGINT; DB triggers for append-only and balanced transactions; non-negative wallet CHECK |
| Double-spend / race protection (§3C) | per-user advisory lock + `FOR UPDATE` in sorted UUID order; tested with concurrent requests |
| Idempotent money APIs | required `Idempotency-Key`, user-scoped, unique index, conflict on reuse with different params |
| Server-enforced 3-minute idle logoff (§3A) | Redis sliding TTL checked on every request |
| Hardware-backed biometric auth (§4B) | challenge-response with Secure Enclave / Keystore keys; nonces single-use (GETDEL, 60s) |
| OTP: 6 digits, 5 min, 3 attempts, rate limited (§1) | `OtpService`; HMAC-peppered hashes; constant-time compare |
| Tiered KYC gating via Plaid IDV (§1, §3B) | `KycService`; tiers enforced on every money endpoint |
| Webhook signature verification (§6) | `PlaidWebhookVerifier`: ES256, kid, 5-minute freshness, body SHA-256 |
| Envelope encryption of bank tokens (§6) | `EnvelopeCrypto` with AWS KMS or a local master key; AES-256-GCM per-record data keys |
| Velocity & AML controls (§6) | rolling 24h/30d limits (incl. pending), max balance, structuring / large cash-in / return-shortfall flags |
| Immutable audit log, audit-of-the-auditors (§5) | `audit_logs` append-only; every admin search, view, export and action is logged |
| Admin RBAC + MFA (§5) | AUDITOR / COMPLIANCE_OPS / SUPER_ADMIN enforced in the API; password + TOTP |
| Compliance exports (§5) | CSV/JSON, filterable, HMAC-signed, export hash audited; CSV formula-injection safe |
| Privacy | users never see other users' phone numbers; logs redact tokens/OTPs/passwords; admin token in httpOnly cookie |
| Transport/headers | `helmet` on the API; strict headers on the dashboard |

## Must-do before production

These are outside what a code repository can deliver, or were deliberately left as follow-ups. Each is a launch blocker unless noted.

1. **Regulatory sponsorship (§6).** A Money Transmitter License (or regional equivalent) or a Banking-as-a-Service sponsor bank holding funds in an FBO account. The ledger's `SYSTEM_CLEARING_ACH` must be reconciled daily against the sponsor bank and Plaid Transfer balances.
2. **TLS 1.3 everywhere and certificate pinning in the app (§6).** Terminate TLS at the load balancer with TLS 1.3; add a pinning module/config plugin to the mobile app.
3. **Admin hardware MFA (WebAuthn) and SSO/VPN (§1, §5).** TOTP is implemented; add WebAuthn and put the dashboard behind the corporate IdP and VPN.
4. **Signed PDF exports (§5).** CSV/JSON with HMAC signatures exist; PDF with a document signature does not.
5. **KMS in production.** Use `KEY_PROVIDER=aws-kms` (or add a GCP KMS provider) and restrict the key policy to the API role.
6. **Least-privilege database roles.** Run the API as a role that cannot `ALTER`/`DISABLE TRIGGER` on `ledger_entries`/`audit_logs`; run migrations with a separate owner role. Ship `audit_logs` to WORM storage.
7. **Secrets management.** Load secrets from a manager (AWS Secrets Manager, Vault), not `.env`.
8. **Twilio Verify fraud guard / geo permissions**, and SIM-swap checks before trusting a new device.
9. **Device integrity**: App Attest / Play Integrity, jailbreak/root heuristics (recommended, not strictly blocking).
10. **Operational**: monitoring and alerting on reconciliation `ok:false`, webhook failures, OTP/biometric failure spikes; backups with PITR; load test the ledger.
11. **Data retention policy** for KYC artifacts and audit logs per your regulator.

## Reporting a vulnerability

Do not open a public issue. Report it privately to the repository maintainers (GitHub private vulnerability reporting).
