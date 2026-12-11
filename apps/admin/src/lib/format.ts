export function usd(cents: string | number | null | undefined): string {
  if (cents === null || cents === undefined) return '—';
  const c = BigInt(cents);
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const whole = (abs / 100n).toLocaleString('en-US');
  return `${neg ? '-' : ''}$${whole}.${(abs % 100n).toString().padStart(2, '0')}`;
}

export function dt(v: string | null | undefined): string {
  if (!v) return '—';
  return new Date(v).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'medium' });
}

export function short(id: string | null | undefined): string {
  return id ? `${id.slice(0, 8)}…` : '—';
}

const STATUS_COLORS: Record<string, string> = {
  POSTED: 'bg-emerald-100 text-emerald-800',
  APPROVED: 'bg-emerald-100 text-emerald-800',
  TIER_1_VERIFIED: 'bg-emerald-100 text-emerald-800',
  CLEARED: 'bg-emerald-100 text-emerald-800',
  PENDING: 'bg-amber-100 text-amber-800',
  NEEDS_REVIEW: 'bg-amber-100 text-amber-800',
  OPEN: 'bg-amber-100 text-amber-800',
  NOT_STARTED: 'bg-slate-100 text-slate-700',
  TIER_0_UNVERIFIED: 'bg-slate-100 text-slate-700',
  FAILED: 'bg-red-100 text-red-800',
  REJECTED: 'bg-red-100 text-red-800',
  SUSPENDED: 'bg-red-100 text-red-800',
  ESCALATED: 'bg-red-100 text-red-800',
  REVERSED: 'bg-purple-100 text-purple-800',
};

export function badgeClass(status: string): string {
  return `inline-block rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_COLORS[status] ?? 'bg-slate-100 text-slate-700'}`;
}
