# Admin dashboard

`apps/admin` is a Next.js 15 App Router app styled with Tailwind 4. It is an internal tool: deploy it behind VPN/SSO (spec §1) and never on the public internet.

## How it talks to the API

- All pages are **server components**. They call the API from the Next.js server with `api()` in `src/lib/api.ts`, which reads the admin token from the httpOnly, `SameSite=Strict` cookie `pw_admin`. The token is never available to browser JavaScript.
- Mutations (login, logout, freeze, unfreeze, KYC review, resolve flag) are **server actions** in `src/lib/actions.ts`, rendered through the small `ActionForm` client component, which shows the result inline and requires a confirmation checkbox for destructive actions.
- `src/middleware.ts` bounces requests without the cookie to `/login`. The API still authorizes every call; a 401 from the API redirects to `/login?expired=1` (admin sessions idle out after 15 minutes).
- Exports stream through the route handler `src/app/exports/download/route.ts`, which forwards the API's `X-Export-Signature` header.
- The dashboard has no database access of its own. Point `ADMIN_READ_DATABASE_URL` (API side) at a read replica to keep audit reads off the primary.

## Pages

| Route | What it shows | Audit written by the API |
| --- | --- | --- |
| `/login` | email + password + TOTP | `ADMIN_LOGIN` / `ADMIN_LOGIN_FAILED` |
| `/` | reconciliation banner (ΣDEBITS = ΣCREDITS, cached-balance drift) and headline counts | — |
| `/transactions` | spec audit query with filters; each row expands to show its double-entry legs | `ADMIN_SEARCH_TX` |
| `/transactions/[id]` | **Trace inspector**: (1) both legs with balance before/after, (2) Plaid transfer id & ACH settlement, (3) sender/recipient KYC & tier, (4) IP, device id, device key fingerprint, idempotency key; plus lifecycle events, reversals and flags | `ADMIN_VIEW_TX` |
| `/users`, `/users/[id]` | search; profile, wallet, devices, banks, flags, recent transactions; freeze/unfreeze; KYC review for `NEEDS_REVIEW` | `ADMIN_SEARCH_USER`, `ADMIN_VIEW_USER`, `ADMIN_FREEZE_USER`, … |
| `/flags` | AML/velocity flags; clear or escalate with a note | `ADMIN_FLAG_CLEARED` / `ADMIN_FLAG_ESCALATED` |
| `/audit` | the immutable audit log with filters | `ADMIN_VIEW_AUDIT_LOG` |
| `/exports` | CSV/JSON by date range, type, KYC tier, minimum amount | `ADMIN_EXPORT_TRANSACTIONS` (with the file's SHA-256) |

## RBAC

| Capability | AUDITOR | COMPLIANCE_OPS | SUPER_ADMIN |
| --- | --- | --- | --- |
| Read everything, export | ✓ | ✓ | ✓ |
| Freeze/unfreeze, KYC review, resolve flags | | ✓ | ✓ |
| Create admins | | | ✓ |

Enforcement is in the API (`requireRole` in `apps/api/src/middleware/adminGuard.ts`). The dashboard only hides buttons the role can't use.

## Verifying an export signature

```bash
expected=$(openssl dgst -sha256 -hmac "$EXPORT_SIGNING_KEY" -hex < transactions.csv | awk '{print $2}')
[ "hmac-sha256=$expected" = "$X_EXPORT_SIGNATURE" ] && echo "untampered"
```

## Develop

```bash
npm run dev:admin           # http://localhost:3000, needs the API on API_BASE_URL
npm run build -w apps/admin # production build (also typechecks)
```
