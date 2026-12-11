import Link from 'next/link';
import { api, canOperate, type AdminMe } from '@/lib/api';
import { freezeAction, kycReviewAction, unfreezeAction } from '@/lib/actions';
import { badgeClass, dt, usd } from '@/lib/format';
import { ActionForm } from '@/components/ActionForm';

interface Detail {
  user: {
    id: string;
    phone_e164: string;
    handle: string | null;
    full_name: string | null;
    email: string | null;
    tier: string;
    kyc_status: string;
    plaid_idv_session_id: string | null;
    created_at: string;
    updated_at: string;
  };
  wallet: { id: string; cached_balance_cents: string; currency: string; created_at: string } | null;
  devices: { id: string; device_identifier: string; platform: string; is_active: boolean; last_authenticated_at: string | null; created_at: string }[];
  bankAccounts: { id: string; institution_name: string | null; account_mask: string | null; status: string; created_at: string }[];
  flags: { id: string; rule: string; status: string; transaction_id: string | null; created_at: string }[];
  recentTransactions: { id: string; tx_type: string; status: string; amount_cents: string; created_at: string }[];
}

/** Opening this page writes ADMIN_VIEW_USER to the audit log. */
export default async function UserDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [d, me] = await Promise.all([api<Detail>(`/admin/users/${id}`), api<AdminMe>('/admin/me')]);
  const u = d.user;
  const operator = canOperate(me);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/users" className="text-sm text-slate-500 hover:underline">
          ← Users
        </Link>
        <h1 className="text-lg font-semibold">{u.full_name ?? u.phone_e164}</h1>
        {u.handle && <span className="text-slate-500">@{u.handle}</span>}
        <span className={badgeClass(u.kyc_status)}>KYC {u.kyc_status}</span>
        <span className={badgeClass(u.tier)}>{u.tier}</span>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <div className="card">
          <div className="text-xs uppercase tracking-wide text-slate-500">Wallet balance</div>
          <div className="mt-1 text-2xl font-semibold">{d.wallet ? usd(d.wallet.cached_balance_cents) : 'Not provisioned'}</div>
          <dl className="mt-3 space-y-1 text-sm">
            <div>Phone: {u.phone_e164}</div>
            <div>Email: {u.email ?? '—'}</div>
            <div>Joined: {dt(u.created_at)}</div>
            <div className="break-all">
              Plaid IDV: <span className="mono">{u.plaid_idv_session_id ?? '—'}</span>
            </div>
            <div className="break-all">
              User id: <span className="mono">{u.id}</span>
            </div>
          </dl>
          <Link className="btn-secondary mt-3" href={`/transactions?userId=${u.id}`}>
            All transactions
          </Link>
        </div>

        <div className="card md:col-span-2">
          <h2 className="mb-2 text-sm font-semibold">Compliance actions</h2>
          {!operator && <p className="text-sm text-slate-500">Your role ({me.role}) is read-only.</p>}
          {operator && (
            <div className="grid gap-4 md:grid-cols-2">
              {u.tier === 'SUSPENDED' ? (
                <ActionForm action={unfreezeAction} submitLabel="Unfreeze account" confirm="I have reviewed this account">
                  <input type="hidden" name="userId" value={u.id} />
                  <input className="input" name="reason" placeholder="Reason (required, audited)" required minLength={3} />
                </ActionForm>
              ) : (
                <ActionForm action={freezeAction} submitLabel="Freeze account" danger confirm="Block all money movement and sign the user out">
                  <input type="hidden" name="userId" value={u.id} />
                  <input className="input" name="reason" placeholder="Reason (required, audited)" required minLength={3} />
                </ActionForm>
              )}
              {u.kyc_status === 'NEEDS_REVIEW' && (
                <ActionForm action={kycReviewAction} submitLabel="Record KYC decision" confirm="I reviewed the Plaid IDV session">
                  <input type="hidden" name="userId" value={u.id} />
                  <select className="input" name="decision" defaultValue="APPROVED">
                    <option value="APPROVED">Approve (Tier 1, provision wallet)</option>
                    <option value="REJECTED">Reject</option>
                  </select>
                  <input className="input" name="reason" placeholder="Reason (required, audited)" required minLength={3} />
                </ActionForm>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="card overflow-x-auto">
          <h2 className="mb-2 text-sm font-semibold">Biometric devices</h2>
          <table className="data-table">
            <thead>
              <tr>
                <th>Device</th>
                <th>Platform</th>
                <th>Active</th>
                <th>Last biometric auth</th>
              </tr>
            </thead>
            <tbody>
              {d.devices.map((v) => (
                <tr key={v.id}>
                  <td className="mono">{v.device_identifier}</td>
                  <td>{v.platform}</td>
                  <td>{v.is_active ? 'yes' : 'no'}</td>
                  <td>{dt(v.last_authenticated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card overflow-x-auto">
          <h2 className="mb-2 text-sm font-semibold">Linked bank accounts</h2>
          <table className="data-table">
            <thead>
              <tr>
                <th>Institution</th>
                <th>Account</th>
                <th>Status</th>
                <th>Linked</th>
              </tr>
            </thead>
            <tbody>
              {d.bankAccounts.map((b) => (
                <tr key={b.id}>
                  <td>{b.institution_name ?? '—'}</td>
                  <td>••{b.account_mask}</td>
                  <td>{b.status}</td>
                  <td>{dt(b.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="card overflow-x-auto">
          <h2 className="mb-2 text-sm font-semibold">Recent transactions</h2>
          <table className="data-table">
            <tbody>
              {d.recentTransactions.map((t) => (
                <tr key={t.id}>
                  <td>
                    <Link className="text-blue-700 hover:underline" href={`/transactions/${t.id}`}>
                      {t.tx_type}
                    </Link>
                  </td>
                  <td>
                    <span className={badgeClass(t.status)}>{t.status}</span>
                  </td>
                  <td className="text-right tabular-nums">{usd(t.amount_cents)}</td>
                  <td>{dt(t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h2 className="mb-2 text-sm font-semibold">AML flags</h2>
          <ul className="space-y-1 text-sm">
            {d.flags.map((f) => (
              <li key={f.id}>
                <span className={badgeClass(f.status)}>{f.status}</span> {f.rule} · {dt(f.created_at)}
              </li>
            ))}
            {d.flags.length === 0 && <li className="text-slate-500">None.</li>}
          </ul>
        </div>
      </div>
    </div>
  );
}
