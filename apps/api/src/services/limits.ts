/**
 * Fees & limits shown to users (onboarding step 4) and enforced at the API layer (spec §6 velocity controls).
 * All amounts in cents. Windows are rolling: "daily" = last 24h, "monthly" = last 30 days.
 */
export const LIMITS = {
  TIER_1_VERIFIED: {
    cashIn: { perTxMin: 100, perTxMax: 100_000, daily: 100_000, monthly: 500_000 },
    cashOut: { perTxMin: 100, perTxMax: 100_000, daily: 100_000, monthly: 500_000 },
    p2p: { perTxMin: 1, perTxMax: 100_000, daily: 100_000, monthly: 500_000 },
    maxBalance: 1_000_000,
  },
} as const;

export const FEES = {
  cashInAch: { flatCents: 0, percentBps: 0, description: 'Standard bank transfer (1-3 business days)' },
  cashOutAch: { flatCents: 0, percentBps: 0, description: 'Standard bank transfer (1-3 business days)' },
  p2p: { flatCents: 0, percentBps: 0, description: 'Send to another PulseWallet user' },
} as const;

/** AML monitoring thresholds that raise compliance_flags for admin review (they do not block). */
export const AML_RULES = {
  /** Cash-out of at least this share of the last 24h of cash-ins is "rapid in-out" structuring. */
  rapidInOutWindowHours: 24,
  rapidInOutRatio: 0.8,
  rapidInOutMinCents: 10_000,
  /** Single cash-ins at or above this are flagged (spec export example: cash-ins > $3,000). */
  largeCashInCents: 300_000,
} as const;
