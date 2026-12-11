import Link from 'next/link';
import { api } from '@/lib/api';
import { badgeClass, dt, short, usd } from '@/lib/format';

interface Leg {
  ledger_entry_id: string;
  account_id: string;
  account_type: string;
  direction: 'DEBIT' | 'CREDIT';
  amount_cents: string;
  balance_after_cents: string;
}
interface Row {
  transaction_id: string;
  idempotency_key: string;
  tx_type: string;
  status: string;
  amount_cents: string;
  plaid_transfer_id: string | null;
  ip_address: string | null;
  created_at: string;
  settled_at: string | null;
  sender_phone: string | null;
  sender_handle: string | null;
  sender_kyc_status: string | null;
  recipient_phone: string | null;
  recipient_handle: string | null;
  recipient_kyc_status: string | null;
  double_entry_legs: Leg[];
}

type Search = { from?: string; to?: string; txType?: string; status?: string; userId?: string; q?: string; page?: string };

function party(phone: string | null, handle: string | null) {
  if (!phone) return <span className="text-slate-400">system</span>;
  return (
    <span>
      {handle ? `@${handle}` : phone}
      {handle && <span className="block text-xs text-slate-500">{phone}</span>}
    </span>
  );
}

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const page = Number(sp.page ?? 0);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (v) qs.set(k, v);
  const data = await api<{ items: Row[]; pageSize: number }>(`/admin/transactions?${qs}`);
  const pageLink = (p: number) => {
    const n = new URLSearchParams(qs);
    n.set('page', String(p));
    return `/transactions?${n}`;
  };

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold">Transactions</h1>
      <form className="card flex flex-wrap items-end gap-3 text-sm" method="get">
        <label className="flex flex-col gap-1">
          From
          <input className="input" type="date" name="from" defaultValue={sp.from} />
        </label>
        <label className="flex flex-col gap-1">
          To
          <input className="input" type="date" name="to" defaultValue={sp.to} />
        </label>
        <label className="flex flex-col gap-1">
          Type
          <select className="input" name="txType" defaultValue={sp.txType ?? ''}>
            <option value="">All</option>
            {['CASH_IN', 'P2P_TRANSFER', 'CASH_OUT', 'MERCHANT_QR', 'REVERSAL'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Status
          <select className="input" name="status" defaultValue={sp.status ?? ''}>
            <option value="">All</option>
            {['PENDING', 'POSTED', 'FAILED', 'REVERSED'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Tx id / idempotency key / Plaid transfer id
          <input className="input w-72" name="q" defaultValue={sp.q} />
        </label>
        {sp.userId && <input type="hidden" name="userId" value={sp.userId} />}
        <button className="btn">Search</button>
      </form>

      <div className="card overflow-x-auto p-0">
        <table className="data-table">
          <thead>
            <tr>
              <th>Created</th>
              <th>Type</th>
              <th>Status</th>
              <th className="text-right">Amount</th>
              <th>Sender</th>
              <th>Recipient</th>
              <th>Ledger legs</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((t) => (
              <tr key={t.transaction_id}>
                <td className="whitespace-nowrap">
                  <Link className="text-blue-700 hover:underline" href={`/transactions/${t.transaction_id}`}>
                    {dt(t.created_at)}
                  </Link>
                  <div className="mono text-slate-500">{short(t.transaction_id)}</div>
                </td>
                <td>{t.tx_type}</td>
                <td>
                  <span className={badgeClass(t.status)}>{t.status}</span>
                </td>
                <td className="text-right font-medium tabular-nums">{usd(t.amount_cents)}</td>
                <td>{party(t.sender_phone, t.sender_handle)}</td>
                <td>{party(t.recipient_phone, t.recipient_handle)}</td>
                <td>
                  {t.double_entry_legs.length === 0 ? (
                    <span className="text-xs text-slate-400">none yet</span>
                  ) : (
                    <details>
                      <summary className="cursor-pointer text-xs text-slate-600">{t.double_entry_legs.length} legs</summary>
                      <ul className="mt-1 space-y-0.5 text-xs">
                        {t.double_entry_legs.map((l) => (
                          <li key={l.ledger_entry_id} className="mono">
                            {l.direction.padEnd(6)} {l.account_type} {usd(l.amount_cents)} → {usd(l.balance_after_cents)}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </td>
              </tr>
            ))}
            {data.items.length === 0 && (
              <tr>
                <td colSpan={7} className="py-6 text-center text-slate-500">
                  No transactions match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex gap-2">
        {page > 0 && (
          <Link className="btn-secondary" href={pageLink(page - 1)}>
            Previous
          </Link>
        )}
        {data.items.length === data.pageSize && (
          <Link className="btn-secondary" href={pageLink(page + 1)}>
            Next
          </Link>
        )}
      </div>
    </div>
  );
}
