import 'dotenv/config';
import { loadConfig } from '../config';
import { buildContainer } from '../container';
import { createLogger } from '../lib/logger';
import { hashPassword, totp } from '../services/adminAuthService';

/**
 * Local-dev helper for admin sign-in trouble:
 *   npm run admin-code -w apps/api -- <email> [new-password]
 * Prints the authenticator code the API expects right now (and the TOTP secret),
 * and optionally resets the admin's password. Refuses to run with NODE_ENV=production.
 */
async function main() {
  const [email, newPassword] = process.argv.slice(2);
  if (!email) throw new Error('usage: admin-code <email> [new-password]');
  const cfg = loadConfig();
  if (cfg.NODE_ENV === 'production') throw new Error('admin-code is a local development helper and cannot run in production');
  if (newPassword !== undefined && newPassword.length < 12) throw new Error('password must be at least 12 characters');
  const c = buildContainer(cfg, createLogger('warn'));
  try {
    const { rows } = await c.db.query(`SELECT id, email, role, is_active, encrypted_totp_secret FROM admin_users WHERE email = lower($1)`, [email]);
    if (!rows[0]) {
      const all = await c.db.query(`SELECT email FROM admin_users ORDER BY created_at`);
      throw new Error(`No admin with email ${email}. Existing admins: ${all.rows.map((r) => r.email).join(', ') || '(none)'}`);
    }
    const admin = rows[0];
    if (newPassword !== undefined) {
      await c.db.query(`UPDATE admin_users SET password_hash = $1 WHERE id = $2`, [hashPassword(newPassword), admin.id]);
      console.log('Password reset.');
    }
    // Clear any login lockout so the next attempt counts.
    await c.redis.del(`rl:admin-login:${admin.email}`);
    const secret = await c.crypto.decrypt(admin.encrypted_totp_secret);
    const remaining = 30 - (Math.floor(Date.now() / 1000) % 30);
    console.log(`Admin:        ${admin.email} (${admin.role}${admin.is_active ? '' : ', DISABLED'})`);
    console.log(`TOTP secret:  ${secret}`);
    console.log(`Current code: ${totp(secret)}  (valid ~${remaining + 30}s)`);
  } finally {
    await c.close();
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
