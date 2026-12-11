/** All money is integer cents. These helpers never use floating-point arithmetic on amounts. */

export function formatCents(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString('en-US');
  return `${neg ? '-' : ''}$${whole}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * Parses user input like "12", "12.5", "$1,234.56" into cents. Returns null for anything invalid,
 * including more than two decimal places.
 */
export function parseDollarsToCents(input: string): number | null {
  const clean = input.replace(/[$,\s]/g, '');
  const m = /^(\d{1,7})(?:\.(\d{0,2}))?$/.exec(clean);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}
