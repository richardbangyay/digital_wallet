-- 001_init.sql
-- Core schema, taken verbatim from the PulseWallet specification (section 2).
-- Amounts are always BIGINT minor units (cents). Never floats.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Core Users Table
CREATE TYPE kyc_status_enum AS ENUM ('NOT_STARTED', 'PENDING', 'APPROVED', 'REJECTED', 'NEEDS_REVIEW');
CREATE TYPE user_tier_enum AS ENUM ('TIER_0_UNVERIFIED', 'TIER_1_VERIFIED', 'SUSPENDED');

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164 VARCHAR(20) UNIQUE NOT NULL,
  handle VARCHAR(32) UNIQUE,              -- e.g., @username for Venmo-style P2P
  full_name VARCHAR(120),
  email VARCHAR(255) UNIQUE,
  kyc_status kyc_status_enum NOT NULL DEFAULT 'NOT_STARTED',
  tier user_tier_enum NOT NULL DEFAULT 'TIER_0_UNVERIFIED',
  plaid_idv_session_id VARCHAR(128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Biometric Device Binding (Hardware-Backed Public Keys)
CREATE TABLE user_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_identifier VARCHAR(128) NOT NULL,
  platform VARCHAR(16) NOT NULL CHECK (platform IN ('IOS', 'ANDROID')),
  biometric_public_key TEXT NOT NULL,     -- PEM-encoded public key from Secure Enclave / Keystore
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_authenticated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, device_identifier)
);

-- 3. OTP Verification Tracking (Hashed Codes Only)
CREATE TABLE otp_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164 VARCHAR(20) NOT NULL,
  otp_hash VARCHAR(255) NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_otp_phone_active ON otp_verifications(phone_e164) WHERE consumed_at IS NULL;

-- 4. Linked External Bank Accounts (Plaid)
CREATE TABLE plaid_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  plaid_item_id VARCHAR(128) UNIQUE NOT NULL,
  encrypted_access_token TEXT NOT NULL,   -- Envelope-encrypted (AWS KMS or local master key)
  institution_name VARCHAR(120),
  account_id VARCHAR(128) NOT NULL,
  account_mask VARCHAR(10),
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Ledger Accounts (User Wallets & Internal System Clearing Accounts)
CREATE TYPE account_type_enum AS ENUM ('USER_WALLET', 'SYSTEM_CLEARING_ACH', 'SYSTEM_FEE_REVENUE');

CREATE TABLE ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id),      -- NULL for system clearing/fee accounts
  account_type account_type_enum NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  cached_balance_cents BIGINT NOT NULL DEFAULT 0, -- Updated atomically with ledger_entries
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT non_negative_user_wallet CHECK (
    account_type != 'USER_WALLET' OR cached_balance_cents >= 0
  )
);

-- 6. High-Level Transactions (Business Events)
CREATE TYPE tx_type_enum AS ENUM ('CASH_IN', 'P2P_TRANSFER', 'CASH_OUT', 'MERCHANT_QR');
CREATE TYPE tx_status_enum AS ENUM ('PENDING', 'POSTED', 'FAILED', 'REVERSED');

CREATE TABLE transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key VARCHAR(128) UNIQUE NOT NULL, -- Prevents duplicate charges on retries
  tx_type tx_type_enum NOT NULL,
  status tx_status_enum NOT NULL DEFAULT 'PENDING',
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  sender_user_id UUID REFERENCES users(id),
  recipient_user_id UUID REFERENCES users(id),
  plaid_transfer_id VARCHAR(128),
  note VARCHAR(280),                      -- Venmo-style memo
  ip_address INET,
  device_id UUID REFERENCES user_devices(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ
);

-- 7. Immutable Double-Entry Ledger Lines (Append-Only; Never UPDATE or DELETE)
CREATE TYPE entry_direction_enum AS ENUM ('DEBIT', 'CREDIT');

CREATE TABLE ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES transactions(id),
  ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id),
  direction entry_direction_enum NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  balance_after_cents BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_ledger_tx ON ledger_entries(transaction_id);
CREATE INDEX idx_ledger_acct_time ON ledger_entries(ledger_account_id, created_at DESC);

-- 8. Immutable Compliance & Admin Audit Log
CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id UUID,                          -- User ID or Admin ID
  actor_type VARCHAR(20) NOT NULL CHECK (actor_type IN ('USER', 'ADMIN', 'SYSTEM', 'WEBHOOK')),
  action VARCHAR(80) NOT NULL,            -- e.g., 'OTP_VERIFIED', 'PLAID_KYC_APPROVED', 'ADMIN_VIEW_TX'
  entity_type VARCHAR(50) NOT NULL,
  entity_id VARCHAR(128) NOT NULL,
  ip_address INET,
  user_agent TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_audit_entity ON audit_logs(entity_type, entity_id);
CREATE INDEX idx_audit_created ON audit_logs(created_at DESC);
