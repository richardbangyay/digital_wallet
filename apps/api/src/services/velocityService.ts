import type { PoolClient } from 'pg';
import { unprocessable } from '../lib/errors';
import { LIMITS } from './limits';

type Kind = 'cashIn' | 'cashOut' | 'p2p';

const TX_TYPE: Record<Kind, string> = { cashIn: 'CASH_IN', cashOut: 'CASH_OUT', p2p: 'P2P_TRANSFER' };
/** Which user column ties a transaction of this kind to the acting user. */
const USER_COLUMN: Record<Kind, string> = { cashIn: 'recipient_user_id', cashOut: 'sender_user_id', p2p: 'sender_user_id' };

/**
 * Serializes money movements per user with a transaction-scoped advisory lock, so two concurrent requests
 * can't both pass the limit check. Call at the start of the DB transaction that records the movement.
 */
export async function lockUser(client: PoolClient, userId: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`user-money:${userId}`]);
}

export async function usage(client: PoolClient, userId: string, kind: Kind): Promise<{ daily: bigint; monthly: bigint }> {
  const { rows } = await client.query(
    `SELECT
       COALESCE(SUM(amount_cents) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours'), 0) AS daily,
       COALESCE(SUM(amount_cents), 0) AS monthly
     FROM transactions
     WHERE ${USER_COLUMN[kind]} = $1
       AND tx_type = $2
       AND status IN ('PENDING', 'POSTED')
       AND created_at >= NOW() - INTERVAL '30 days'`,
    [userId, TX_TYPE[kind]],
  );
  return { daily: BigInt(rows[0].daily), monthly: BigInt(rows[0].monthly) };
}

/** Throws 422 VELOCITY_LIMIT_EXCEEDED / AMOUNT_OUT_OF_RANGE. Assumes lockUser() was already called. */
export async function enforceLimits(client: PoolClient, userId: string, kind: Kind, amountCents: number): Promise<void> {
  const l = LIMITS.TIER_1_VERIFIED[kind];
  if (amountCents < l.perTxMin || amountCents > l.perTxMax) {
    throw unprocessable('AMOUNT_OUT_OF_RANGE', `Amount must be between ${l.perTxMin} and ${l.perTxMax} cents`, { min: l.perTxMin, max: l.perTxMax });
  }
  const u = await usage(client, userId, kind);
  const amt = BigInt(amountCents);
  if (u.daily + amt > BigInt(l.daily)) {
    throw unprocessable('VELOCITY_LIMIT_EXCEEDED', 'This would exceed your 24-hour limit', { window: 'daily', limitCents: l.daily, usedCents: u.daily.toString() });
  }
  if (u.monthly + amt > BigInt(l.monthly)) {
    throw unprocessable('VELOCITY_LIMIT_EXCEEDED', 'This would exceed your 30-day limit', { window: 'monthly', limitCents: l.monthly, usedCents: u.monthly.toString() });
  }
}
