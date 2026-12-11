// Test configuration. Override TEST_DATABASE_URL / TEST_REDIS_URL to point at other instances.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://wallet:wallet@localhost:5432/wallet_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15';
process.env.JWT_SECRET = 'test-jwt-secret-0123456789abcdef0123456789';
process.env.ADMIN_JWT_SECRET = 'test-admin-jwt-secret-0123456789abcdef01234';
process.env.OTP_PEPPER = 'test-otp-pepper-0123456789';
process.env.EXPORT_SIGNING_KEY = 'test-export-signing-key';
process.env.KEY_PROVIDER = 'local';
process.env.LOCAL_MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.PLAID_MODE = 'mock';
process.env.PLAID_WEBHOOK_VERIFICATION = 'on';
process.env.SMS_SENDER = 'console';
process.env.OTP_PROVIDER = 'local';
process.env.OTP_IP_LIMIT_PER_HOUR = '100000';
// Keep local-dev-only settings from a developer's apps/api/.env out of tests. test/helpers.ts imports
// scripts/migrate.ts, which loads dotenv; dotenv never overrides a variable that is already set, and
// config.ts reads an empty value as "not set". Tests that need these settings pass them explicitly.
process.env.ADMIN_DEV_FIXED_TOTP = '';
process.env.DEV_ADMIN_EMAIL = '';
process.env.DEV_ADMIN_PASSWORD = '';
