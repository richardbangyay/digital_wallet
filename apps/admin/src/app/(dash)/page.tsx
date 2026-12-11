import Link from 'next/link';
import { api } from '@/lib/api';
import { usd } from '@/lib/format';
import { ReconciliationBanner, type Reconciliation } from '@/components/ReconciliationBanner';

type Overview = Record<string, number>;

export default async function OverviewPage() {
  const [o, r] = await Promise.all([api<Overview>('/admin/overview'), api<Reconciliation>('/admin/reconciliation')]);
  const stats: { label: string; value: string; href?: string }[] = [
    { label: 'Users', value: o.users_total.toLocaleString(), href: '/users' },
    { label: 'Verified (Tier 1)', value: o.users_verified.toLocaleString() },
    { label: 'Suspended', value: o.users_suspended.toLocaleString() },
    { label: 'KYC needs review', value: o.kyc_needs_review.toLocaleString(), href: '/users' },
    { label: 'Transactions (24h)', value: o.tx_24h.toLocaleString(), href: '/transactions' },
    { label: 'Posted volume (24h)', value: usd(o.volume_24h_cents) },
    { label: 'Pending ACH', value: o.tx_pending.toLocaleString(), href: '/transactions?status=PENDING' },
    { label: 'Open AML flags', value: o.flags_open.toLocaleString(), href: '/flags' },
  ];
  return (
    <div className="flex flex-col gap-4">
      <ReconciliationBanner r={r} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stats.map((s) => {
          const body = (
            <div className="card">
              <div className="text-xs uppercase tracking-wide text-slate-500">{s.label}</div>
              <div className="mt-1 text-2xl font-semibold">{s.value}</div>
            </div>
          );
          return s.href ? (
            <Link key={s.label} href={s.href} className="hover:opacity-80">
              {body}
            </Link>
          ) : (
            <div key={s.label}>{body}</div>
          );
        })}
      </div>
    </div>
  );
}
