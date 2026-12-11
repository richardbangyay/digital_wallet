import Link from 'next/link';
import { api, canOperate, type AdminMe } from '@/lib/api';
import { resolveFlagAction } from '@/lib/actions';
import { badgeClass, dt, usd } from '@/lib/format';
import { ActionForm } from '@/components/ActionForm';

interface Flag {
  id: string;
  user_id: string;
  transaction_id: string | null;
  rule: string;
  status: string;
  metadata: Record<string, unknown>;
  created_at: string;
  reviewed_at: string | null;
  phone_e164: string;
  handle: string | null;
  full_name: string | null;
  tx_amount_cents: string | null;
  tx_type: string | null;
}

const RULES: Record<string, string> = {
  RAPID_CASH_IN_CASH_OUT: 'Cash-out of most of the last 24h of cash-ins (structuring pattern)',
  LARGE_CASH_IN: 'Single cash-in at or above the large-amount threshold',
  ACH_RETURN_SHORTFALL: 'ACH return after the funds were already spent',
};

export default async function FlagsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { status = 'OPEN' } = await searchParams;
  const [flags, me] = await Promise.all([api<Flag[]>(`/admin/flags${status === 'ALL' ? '' : `?status=${status}`}`), api<AdminMe>('/admin/me')]);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-4">
        <h1 className="text-lg font-semibold">AML / velocity flags</h1>
        <nav className="flex gap-2 text-sm">
          {['OPEN', 'ESCALATED', 'CLEARED', 'ALL'].map((s) => (
            <Link key={s} href={`/flags?status=${s}`} className={s === status ? 'btn' : 'btn-secondary'}>
              {s}
            </Link>
          ))}
        </nav>
      </div>
      <div className="flex flex-col gap-3">
        {flags.map((f) => (
          <div key={f.id} className="card flex flex-wrap gap-6">
            <div className="min-w-64 flex-1">
              <div className="flex items-center gap-2">
                <span className={badgeClass(f.status)}>{f.status}</span>
                <strong>{f.rule}</strong>
              </div>
              <p className="mt-1 text-sm text-slate-600">{RULES[f.rule] ?? ''}</p>
              <p className="mt-2 text-sm">
                <Link className="text-blue-700 hover:underline" href={`/users/${f.user_id}`}>
                  {f.full_name ?? f.phone_e164}
                </Link>{' '}
                {f.handle && <span className="text-slate-500">@{f.handle}</span>} · raised {dt(f.created_at)}
              </p>
              {f.transaction_id && (
                <p className="text-sm">
                  <Link className="text-blue-700 hover:underline" href={`/transactions/${f.transaction_id}`}>
                    {f.tx_type} {usd(f.tx_amount_cents)}
                  </Link>
                </p>
              )}
              <pre className="mono mt-2 overflow-x-auto rounded bg-slate-50 p-2">{JSON.stringify(f.metadata, null, 2)}</pre>
            </div>
            {f.status === 'OPEN' && canOperate(me) && (
              <div className="w-80">
                <ActionForm action={resolveFlagAction} submitLabel="Resolve">
                  <input type="hidden" name="flagId" value={f.id} />
                  <select className="input" name="status" defaultValue="CLEARED">
                    <option value="CLEARED">Clear (legitimate activity)</option>
                    <option value="ESCALATED">Escalate (SAR review)</option>
                  </select>
                  <textarea className="input" name="note" placeholder="Review note (required, audited)" required minLength={3} rows={2} />
                </ActionForm>
              </div>
            )}
          </div>
        ))}
        {flags.length === 0 && <p className="text-sm text-slate-500">No {status.toLowerCase()} flags.</p>}
      </div>
    </div>
  );
}
