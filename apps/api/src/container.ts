import type { Logger } from 'pino';
import type { Config } from './config';
import { createDb, type Db } from './lib/db';
import { createRedis, type RedisClient } from './lib/redis';
import { AdminAuthService } from './services/adminAuthService';
import { AdminService } from './services/adminService';
import { AuthService } from './services/authService';
import { BiometricChallengeStore } from './services/biometricService';
import { createKeyProvider, EnvelopeCrypto } from './services/envelopeCrypto';
import { KycService } from './services/kycService';
import { LedgerService } from './services/ledgerService';
import { OtpService, TwilioVerifyDelegate } from './services/otpService';
import { createPlaidGateway, type PlaidGateway } from './services/plaidGateway';
import { PlaidWebhookVerifier } from './services/plaidWebhookVerifier';
import { RateLimiter } from './services/rateLimiter';
import { SessionService } from './services/sessionService';
import { createSmsSender, createTwilioClient, type SmsSender } from './services/smsSender';
import { WalletService } from './services/walletService';

/** Every long-lived dependency, wired once. Tests build their own with fakes via `overrides`. */
export interface Container {
  config: Config;
  logger: Logger;
  db: Db;
  readDb: Db;
  redis: RedisClient;
  plaid: PlaidGateway;
  sms: SmsSender | null;
  crypto: EnvelopeCrypto;
  rateLimiter: RateLimiter;
  sessions: SessionService;
  ledger: LedgerService;
  auth: AuthService;
  kyc: KycService;
  wallet: WalletService;
  adminAuth: AdminAuthService;
  admin: AdminService;
  webhookVerifier: PlaidWebhookVerifier;
  close(): Promise<void>;
}

export function buildContainer(
  config: Config,
  logger: Logger,
  overrides: Partial<Pick<Container, 'db' | 'readDb' | 'redis' | 'plaid' | 'sms'>> = {},
): Container {
  const db = overrides.db ?? createDb(config.DATABASE_URL);
  const readDb = overrides.readDb ?? (config.ADMIN_READ_DATABASE_URL ? createDb(config.ADMIN_READ_DATABASE_URL) : db);
  const redis = overrides.redis ?? createRedis(config.REDIS_URL);
  const plaid = overrides.plaid ?? createPlaidGateway(config);
  const crypto = new EnvelopeCrypto(createKeyProvider(config));
  const rateLimiter = new RateLimiter(redis);
  const sessions = new SessionService(redis, config.JWT_SECRET, config.SESSION_IDLE_TIMEOUT_SECONDS, config.SESSION_MAX_AGE_SECONDS);
  const ledger = new LedgerService(db);

  let sms: SmsSender | null = null;
  let delegate: TwilioVerifyDelegate | null = null;
  if (config.OTP_PROVIDER === 'twilio-verify') {
    if (!config.TWILIO_VERIFY_SERVICE_SID) throw new Error('OTP_PROVIDER=twilio-verify requires TWILIO_VERIFY_SERVICE_SID');
    delegate = new TwilioVerifyDelegate(createTwilioClient(config), config.TWILIO_VERIFY_SERVICE_SID);
  } else {
    sms = overrides.sms ?? createSmsSender(config, logger);
  }
  const otp = new OtpService(
    db,
    rateLimiter,
    { pepper: config.OTP_PEPPER, ttlSeconds: config.OTP_TTL_SECONDS, maxAttempts: config.OTP_MAX_ATTEMPTS, appName: config.PLAID_CLIENT_NAME, ipLimitPerHour: config.OTP_IP_LIMIT_PER_HOUR },
    sms,
    delegate,
  );

  const auth = new AuthService(db, otp, sessions, new BiometricChallengeStore(redis), rateLimiter);
  const kyc = new KycService(db, plaid, ledger, config.API_BASE_URL);
  const wallet = new WalletService(db, ledger, plaid, crypto, logger);
  const adminAuth = new AdminAuthService(db, redis, crypto, rateLimiter, config.ADMIN_JWT_SECRET, config.ADMIN_SESSION_IDLE_TIMEOUT_SECONDS,
    config.NODE_ENV === 'production' ? undefined : (info) => logger.warn(info, `Admin login failed: ${info.reason} (shown in development only)`),
    config.NODE_ENV === 'production' ? undefined : config.ADMIN_DEV_FIXED_TOTP,
  );
  const admin = new AdminService(db, readDb, ledger, sessions, config.EXPORT_SIGNING_KEY);

  return {
    config,
    logger,
    db,
    readDb,
    redis,
    plaid,
    sms,
    crypto,
    rateLimiter,
    sessions,
    ledger,
    auth,
    kyc,
    wallet,
    adminAuth,
    admin,
    webhookVerifier: new PlaidWebhookVerifier(plaid),
    async close() {
      await redis.quit().catch(() => undefined);
      if (readDb !== db) await readDb.end();
      await db.end();
    },
  };
}
