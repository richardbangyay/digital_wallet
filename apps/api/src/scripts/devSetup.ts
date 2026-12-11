import 'dotenv/config';
import { loadConfig } from '../config';
import { buildContainer } from '../container';
import { createLogger } from '../lib/logger';
import { hashPassword } from '../services/adminAuthService';
import { migrate } from './migrate';
import { seed } from './seed';

/**
 * LOCAL DEVELOPMENT ONLY. One-shot setup that `docker compose up` runs before starting the API:
 *   1. applies migrations,
 *   2. loads the demo users (@alex, @sam),
 *   3. makes sure the test admin from DEV_ADMIN_EMAIL / DEV_ADMIN_PASSWORD exists, is active and has that password,
 *   4. prints the dashboard URL and sign-in details.
 * Safe to run on every start. Refuses to run with NODE_ENV=production.
 */
async function main() {
  const cfg = loadConfig();
  if (cfg.NODE_ENV === 'production') throw new Error('dev-setup is a local development helper and cannot run in production');

  await migrate(cfg.DATABASE_URL, (m) => console.log(`[dev-setup] ${m}`));

  const c = buildContainer(cfg, createLogger('warn'));
  try {
    console.log(`[dev-setup] ${await seed(c)}`);

    const email = cfg.DEV_ADMIN_EMAIL;
    const password = cfg.DEV_ADMIN_PASSWORD;
    if (!email || !password) {
      console.log('[dev-setup] DEV_ADMIN_EMAIL / DEV_ADMIN_PASSWORD not set; no test admin created.');
      return;
    }
    const { rows } = await c.db.query(`SELECT id FROM admin_users WHERE email = lower($1)`, [email]);
    let totpSecret: string | undefined;
    if (rows[0]) {
      await c.db.query(`UPDATE admin_users SET password_hash = $1, is_active = TRUE, role = 'SUPER_ADMIN' WHERE id = $2`, [hashPassword(password), rows[0].id]);
    } else {
      totpSecret = (await c.adminAuth.createAdmin({ email, password, role: 'SUPER_ADMIN' })).totpSecret;
    }
    // A fresh start should never be blocked by failed attempts from a previous run.
    await c.redis.del(`rl:admin-login:${email.toLowerCase()}`);

    const url = process.env.DEV_DASHBOARD_URL ?? 'http://localhost:3000';
    const code = cfg.ADMIN_DEV_FIXED_TOTP
      ? `${cfg.ADMIN_DEV_FIXED_TOTP}   (fixed local-dev code, no authenticator app needed)`
      : `use your authenticator app${totpSecret ? ` (secret ${totpSecret})` : ''}, or: npm run admin-code -w apps/api -- ${email}`;
    const line = '='.repeat(72);
    console.log(
      [
        '',
        line,
        '  PulseWallet admin dashboard (local development)',
        '',
        `  Open:      ${url}`,
        `  Email:     ${email.toLowerCase()}`,
        `  Password:  ${password}`,
        `  Code:      ${code}`,
        '',
        '  The login page also has a "Fill in test admin" button.',
        line,
        '',
      ].join('\n'),
    );
  } finally {
    await c.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
