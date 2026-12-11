import 'dotenv/config';
import { loadConfig } from '../config';
import { buildContainer } from '../container';
import { createLogger } from '../lib/logger';
import type { AdminRole } from '../services/adminAuthService';

/**
 * Bootstrap an admin account:  npm run create-admin -w apps/api -- <email> <password> [ROLE]
 * Prints the TOTP secret / otpauth URL once; add it to an authenticator app.
 */
async function main() {
  const [email, password, role = 'SUPER_ADMIN'] = process.argv.slice(2);
  if (!email || !password) throw new Error('usage: create-admin <email> <password> [AUDITOR|COMPLIANCE_OPS|SUPER_ADMIN]');
  if (password.length < 12) throw new Error('password must be at least 12 characters');
  const c = buildContainer(loadConfig(), createLogger('warn'));
  try {
    const out = await c.adminAuth.createAdmin({ email, password, role: role as AdminRole });
    console.log(`Created ${out.admin.role} ${out.admin.email} (${out.admin.id})`);
    console.log(`TOTP secret: ${out.totpSecret}`);
    console.log(`otpauth URL: ${out.otpauthUrl}`);
  } finally {
    await c.close();
  }
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
