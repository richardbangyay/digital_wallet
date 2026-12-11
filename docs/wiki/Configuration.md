# Configuration

The API validates its environment at startup (`apps/api/src/config.ts`) and exits with a list of problems if anything is missing or unsafe. `apps/api/.env.example` has working development values.

## API

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` turns on the safety checks below |
| `PORT` | `4000` | |
| `API_BASE_URL` | `http://localhost:4000` | public URL; Plaid webhooks go to `${API_BASE_URL}/webhooks/plaid` |
| `CORS_ORIGINS` | `http://localhost:3000` | comma-separated |
| `TRUST_PROXY` | off | set `true` behind a load balancer so `req.ip` (audit, rate limits) is the client IP |
| `LOG_LEVEL` | `info` | pino; auth headers, OTPs, tokens and passwords are redacted |
| `DATABASE_URL` | required | primary Postgres |
| `ADMIN_READ_DATABASE_URL` | — | read replica for admin read queries |
| `REDIS_URL` | required | |
| `JWT_SECRET` | required, ≥ 32 chars | user session tokens |
| `ADMIN_JWT_SECRET` | required, ≥ 32 chars | admin tokens (separate on purpose) |
| `SESSION_IDLE_TIMEOUT_SECONDS` | `180` | the spec's 3-minute auto-logoff |
| `SESSION_MAX_AGE_SECONDS` | `43200` | hard cap on a session |
| `ADMIN_SESSION_IDLE_TIMEOUT_SECONDS` | `900` | |
| `ADMIN_DEV_FIXED_TOTP` | — | **local dev only**: 6 digits accepted in place of the admin TOTP (password still checked). Refused in production |
| `DEV_ADMIN_EMAIL`, `DEV_ADMIN_PASSWORD` | — | **local dev only**: test admin created/reset by `npm run dev-setup -w apps/api` and shown on the login page. Refused in production |
| `OTP_PEPPER` | required, ≥ 16 chars | HMAC key for OTP hashes |
| `OTP_TTL_SECONDS` | `300` | |
| `OTP_MAX_ATTEMPTS` | `3` | |
| `OTP_IP_LIMIT_PER_HOUR` | `20` | per-phone limit is fixed at 3 per 10 minutes |
| `OTP_PROVIDER` | `local` | `local` or `twilio-verify` |
| `SMS_SENDER` | `console` | `console` (dev; refused in production with `local` OTP) or `twilio` |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | — | needed for either Twilio mode |
| `TWILIO_FROM_NUMBER` | — | for `SMS_SENDER=twilio` |
| `TWILIO_VERIFY_SERVICE_SID` | — | for `OTP_PROVIDER=twilio-verify` |
| `PLAID_MODE` | `mock` | `mock` (refused in production) or `live` |
| `PLAID_ENV` | `sandbox` | `sandbox` or `production` |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_IDV_TEMPLATE_ID` | — | required when `PLAID_MODE=live` |
| `PLAID_CLIENT_NAME` | `PulseWallet` | shown in Plaid Link, used in SMS text |
| `PLAID_WEBHOOK_VERIFICATION` | `on` | `off` only for local experiments; refused in production |
| `KEY_PROVIDER` | `local` | `local` or `aws-kms` |
| `LOCAL_MASTER_KEY` | — | base64 of 32 random bytes (`openssl rand -base64 32`) |
| `AWS_KMS_KEY_ID`, `AWS_REGION` | — | for `aws-kms`; credentials come from the standard AWS chain |
| `EXPORT_SIGNING_KEY` | required, ≥ 16 chars | HMAC key for compliance exports |

Velocity limits, fees and AML thresholds are code, not env (`apps/api/src/services/limits.ts`), so they are reviewed like any other change.

## Admin dashboard

| Variable | Default | Notes |
| --- | --- | --- |
| `API_BASE_URL` | `http://localhost:4000` | server-side only |
| `ADMIN_COOKIE_SECURE` | `true` when `NODE_ENV=production` | set `false` only for plain-http local stacks (the Docker compose file does, because Safari drops Secure cookies on `http://localhost`) |

## Mobile

| Setting | Where |
| --- | --- |
| API base URL | `EXPO_PUBLIC_API_BASE_URL` at build time, else `app.json → expo.extra.apiBaseUrl` |
| Bundle ids, Face ID text, permissions | `app.json` |

## Generating production secrets

```bash
openssl rand -base64 48   # JWT_SECRET, ADMIN_JWT_SECRET, OTP_PEPPER, EXPORT_SIGNING_KEY (one each)
openssl rand -base64 32   # LOCAL_MASTER_KEY (prefer KEY_PROVIDER=aws-kms in production)
```

Rotating `OTP_PEPPER` invalidates live codes only. Rotating `JWT_SECRET` logs everyone out. `LOCAL_MASTER_KEY` cannot be rotated without re-encrypting `plaid_items` and `admin_users` secrets, which is one more reason to use KMS.
