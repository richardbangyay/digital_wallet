import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

/** Optional setting where an empty value (`FOO=`) means "not set". */
const blankAsUnset = <T extends z.ZodTypeAny>(inner: T) => z.preprocess((v) => (v === '' ? undefined : v), inner.optional());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  API_BASE_URL: z.string().url().default('http://localhost:4000'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  TRUST_PROXY: bool,

  DATABASE_URL: z.string().min(1),
  /** Optional read replica used by the admin dashboard's read-only queries. */
  ADMIN_READ_DATABASE_URL: z.string().optional(),
  REDIS_URL: z.string().min(1),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  ADMIN_JWT_SECRET: z.string().min(32, 'ADMIN_JWT_SECRET must be at least 32 characters'),
  /** Strict sliding idle window for user sessions (spec: 180s). */
  SESSION_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(180),
  /** Hard cap on a session regardless of activity. */
  SESSION_MAX_AGE_SECONDS: z.coerce.number().int().positive().default(12 * 60 * 60),
  ADMIN_SESSION_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(15 * 60),

  /** Pepper mixed into OTP hashes so a DB dump alone cannot brute-force codes. */
  OTP_PEPPER: z.string().min(16),
  OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  /** OTP sends allowed per client IP per hour (per-phone limit is fixed at 3 per 10 minutes). */
  OTP_IP_LIMIT_PER_HOUR: z.coerce.number().int().positive().default(20),
  /** `local` = we generate & hash the code and send via SMS sender; `twilio-verify` = delegate to Twilio Verify. */
  OTP_PROVIDER: z.enum(['local', 'twilio-verify']).default('local'),
  /** `console` logs codes (dev only); `twilio` sends real SMS via Programmable Messaging. */
  SMS_SENDER: z.enum(['console', 'twilio']).default('console'),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  TWILIO_VERIFY_SERVICE_SID: z.string().optional(),

  /** `mock` runs a built-in fake Plaid so the full flow works locally without credentials. */
  PLAID_MODE: z.enum(['live', 'mock']).default('mock'),
  PLAID_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  PLAID_CLIENT_ID: z.string().optional(),
  PLAID_SECRET: z.string().optional(),
  PLAID_IDV_TEMPLATE_ID: z.string().optional(),
  PLAID_CLIENT_NAME: z.string().default('PulseWallet'),
  /** Must stay on outside local dev; refuses to start in production otherwise. */
  PLAID_WEBHOOK_VERIFICATION: z.enum(['on', 'off']).default('on'),

  /** `local` = AES-256-GCM master key from env; `aws-kms` = AWS KMS envelope encryption. */
  KEY_PROVIDER: z.enum(['local', 'aws-kms']).default('local'),
  LOCAL_MASTER_KEY: z.string().optional(), // base64, 32 bytes
  AWS_KMS_KEY_ID: z.string().optional(),
  AWS_REGION: z.string().optional(),

  /** HMAC key used to sign compliance exports. */
  EXPORT_SIGNING_KEY: z.string().min(16),

  /**
   * LOCAL DEVELOPMENT ONLY. When set, admin sign-in also accepts this fixed 6-digit code in place of the
   * authenticator code (the email and password are still checked). Refused when NODE_ENV=production.
   */
  ADMIN_DEV_FIXED_TOTP: blankAsUnset(z.string().regex(/^\d{6}$/, 'ADMIN_DEV_FIXED_TOTP must be exactly 6 digits')),
  /** LOCAL DEVELOPMENT ONLY: test admin that `dev-setup` creates and that the login page offers to fill in. */
  DEV_ADMIN_EMAIL: blankAsUnset(z.string().email()),
  DEV_ADMIN_PASSWORD: blankAsUnset(z.string().min(12, 'DEV_ADMIN_PASSWORD must be at least 12 characters')),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  ');
    throw new Error(`Invalid configuration:\n  ${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === 'production') {
    if (cfg.PLAID_WEBHOOK_VERIFICATION === 'off') throw new Error('PLAID_WEBHOOK_VERIFICATION cannot be off in production');
    if (cfg.SMS_SENDER === 'console' && cfg.OTP_PROVIDER === 'local') throw new Error('SMS_SENDER=console is not allowed in production');
    if (cfg.PLAID_MODE === 'mock') throw new Error('PLAID_MODE=mock is not allowed in production');
    if (cfg.ADMIN_DEV_FIXED_TOTP) throw new Error('ADMIN_DEV_FIXED_TOTP is a local development setting and is not allowed in production');
    if (cfg.DEV_ADMIN_EMAIL || cfg.DEV_ADMIN_PASSWORD) throw new Error('DEV_ADMIN_EMAIL/DEV_ADMIN_PASSWORD are local development settings and are not allowed in production');
  }
  if (cfg.PLAID_MODE === 'live' && (!cfg.PLAID_CLIENT_ID || !cfg.PLAID_SECRET || !cfg.PLAID_IDV_TEMPLATE_ID)) {
    throw new Error('PLAID_MODE=live requires PLAID_CLIENT_ID, PLAID_SECRET and PLAID_IDV_TEMPLATE_ID');
  }
  if (cfg.KEY_PROVIDER === 'local' && !cfg.LOCAL_MASTER_KEY) throw new Error('KEY_PROVIDER=local requires LOCAL_MASTER_KEY');
  if (cfg.KEY_PROVIDER === 'aws-kms' && !cfg.AWS_KMS_KEY_ID) throw new Error('KEY_PROVIDER=aws-kms requires AWS_KMS_KEY_ID');
  return cfg;
}
