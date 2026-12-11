-- 002_hardening.sql
-- Additions on top of the spec schema that the spec's own code and rules depend on.

-- One wallet per user per type, so the spec's "INSERT ... ON CONFLICT DO NOTHING" is idempotent.
CREATE UNIQUE INDEX uq_ledger_user_account ON ledger_accounts(user_id, account_type) WHERE user_id IS NOT NULL;
-- Exactly one of each system account.
CREATE UNIQUE INDEX uq_ledger_system_account ON ledger_accounts(account_type) WHERE user_id IS NULL;

INSERT INTO ledger_accounts (user_id, account_type, currency) VALUES
  (NULL, 'SYSTEM_CLEARING_ACH', 'USD'),
  (NULL, 'SYSTEM_FEE_REVENUE', 'USD');

-- Reversals (returned ACH, failed cash-out) are new, opposite-direction transactions that point
-- at the transaction they undo. The original is marked REVERSED; its ledger lines are never touched.
ALTER TYPE tx_type_enum ADD VALUE IF NOT EXISTS 'REVERSAL';
ALTER TABLE transactions ADD COLUMN reverses_transaction_id UUID REFERENCES transactions(id);
ALTER TABLE transactions ADD COLUMN plaid_item_id UUID REFERENCES plaid_items(id);
ALTER TABLE transactions ADD COLUMN failure_reason VARCHAR(255);
CREATE INDEX idx_tx_created ON transactions(created_at DESC);
CREATE INDEX idx_tx_sender_time ON transactions(sender_user_id, created_at DESC);
CREATE INDEX idx_tx_recipient_time ON transactions(recipient_user_id, created_at DESC);
CREATE UNIQUE INDEX uq_tx_plaid_transfer ON transactions(plaid_transfer_id) WHERE plaid_transfer_id IS NOT NULL;

-- Append-only enforcement for the ledger and the audit log.
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_entries_no_truncate
  BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Every transaction's legs must balance (sum of DEBITs = sum of CREDITs), checked at COMMIT.
CREATE OR REPLACE FUNCTION assert_transaction_balanced() RETURNS trigger AS $$
DECLARE
  imbalance BIGINT;
BEGIN
  SELECT COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount_cents ELSE -amount_cents END), 0)
    INTO imbalance
    FROM ledger_entries
   WHERE transaction_id = NEW.transaction_id;
  IF imbalance <> 0 THEN
    RAISE EXCEPTION 'Unbalanced ledger transaction % (imbalance % cents)', NEW.transaction_id, imbalance
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_transaction_balanced();

-- Keep users.updated_at honest.
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER users_touch_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- AML / velocity flags raised for admin review.
CREATE TYPE flag_status_enum AS ENUM ('OPEN', 'CLEARED', 'ESCALATED');
CREATE TABLE compliance_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  transaction_id UUID REFERENCES transactions(id),
  rule VARCHAR(64) NOT NULL,              -- e.g. 'RAPID_CASH_IN_CASH_OUT', 'LARGE_CASH_IN', 'ACH_RETURN_SHORTFALL'
  status flag_status_enum NOT NULL DEFAULT 'OPEN',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_flags_status ON compliance_flags(status, created_at DESC);

-- Admin dashboard operators (RBAC + TOTP MFA).
CREATE TYPE admin_role_enum AS ENUM ('AUDITOR', 'COMPLIANCE_OPS', 'SUPER_ADMIN');
CREATE TABLE admin_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role admin_role_enum NOT NULL,
  encrypted_totp_secret TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Cursor storage for Plaid /transfer/event/sync.
CREATE TABLE plaid_sync_state (
  key VARCHAR(64) PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
