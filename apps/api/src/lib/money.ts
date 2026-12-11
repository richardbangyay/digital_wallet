/** Cents in, cents out. Amounts cross the API as integer cents; the DB stores BIGINT. */

export const MAX_SINGLE_TX_CENTS = 10_000_000; // $100,000 hard ceiling on any single API amount

export function toCentsNumber(v: string | number | bigint): number {
  const n = typeof v === 'bigint' ? Number(v) : Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`Unsafe cents value: ${v}`);
  return n;
}

/** Plaid's transfer API takes decimal strings like "12.34". */
export function centsToDecimalString(cents: number | bigint): string {
  const c = BigInt(cents);
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function formatUsd(cents: number | bigint): string {
  return `$${centsToDecimalString(cents)}`;
}
