import 'dotenv/config';
import crypto from 'node:crypto';
import { loadConfig } from '../config';
import { buildContainer } from '../container';
import { createLogger } from '../lib/logger';
import type { Container } from '../container';
import { writeAudit } from '../services/auditService';

/**
 * Local demo data: two verified users with wallets, a cash-in for each and a P2P payment between them,
 * all posted through the real ledger so reconciliation stays at zero. Idempotent: safe to re-run.
 */
export async function seed(c: Container): Promise<string> {
  const people = [
    { phone: '+14155550101', handle: 'alex', name: 'Alex Rivera', email: 'alex@example.com' },
    { phone: '+14155550102', handle: 'sam', name: 'Sam Chen', email: 'sam@example.com' },
  ];
  const ids: string[] = [];
  for (const p of people) {
    const { rows } = await c.db.query(
      `INSERT INTO users (phone_e164, handle, full_name, email, kyc_status, tier)
       VALUES ($1, $2, $3, $4, 'APPROVED', 'TIER_1_VERIFIED')
       ON CONFLICT (phone_e164) DO UPDATE SET handle = EXCLUDED.handle RETURNING id`,
      [p.phone, p.handle, p.name, p.email],
    );
    ids.push(rows[0].id);
    await c.db.transaction((client) => c.ledger.provisionWallet(rows[0].id, client));
  }
  const clearing = await c.ledger.systemAccountId('SYSTEM_CLEARING_ACH');
  for (const [i, id] of ids.entries()) {
    const wallet = (await c.ledger.walletAccountId(id))!;
    await c.ledger.executeDoubleEntryTransfer({
      idempotencyKey: `seed:cash-in:${i}`,
      txType: 'CASH_IN',
      amountCents: 50_000,
      recipientUserId: id,
      debitAccountId: clearing,
      creditAccountId: wallet,
    });
  }
  const [a, b] = await Promise.all(ids.map((id) => c.ledger.walletAccountId(id)));
  await c.ledger.executeDoubleEntryTransfer({
    idempotencyKey: 'seed:p2p:0',
    txType: 'P2P_TRANSFER',
    amountCents: 1_250,
    senderUserId: ids[0],
    recipientUserId: ids[1],
    note: 'Tacos 🌮',
    debitAccountId: a!,
    creditAccountId: b!,
  });
  await writeAudit(c.db, { actorType: 'SYSTEM', action: 'DEV_SEED', entityType: 'SYSTEM', entityId: crypto.randomUUID() });
  return 'Seeded users @alex (+14155550101) and @sam (+14155550102) with $500 each and one $12.50 payment.';
}

async function main() {
  const config = loadConfig();
  if (config.NODE_ENV === 'production') throw new Error('Refusing to seed a production database');
  const c = buildContainer(config, createLogger('warn'));
  try {
    console.log(await seed(c));
  } finally {
    await c.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
