import Link from 'next/link';
import { api } from '@/lib/api';
import { badgeClass, dt, usd } from '@/lib/format';

interface Party {
  id: string;
  phone: string;
  handle: string | null;
  name: string | null;
  kycStatus: string;
  tier: string;
}
interface Trace {
  transaction: {
    id: string;
    idempotencyKey: string;
    type: string;
    status: string;
    amountCents: string;
    currency: string;
    note: string | null;
    failureReason: string | null;
    createdAt: string;
    settledAt: string | null;
    reversesTransactionId: string | null;
  };
  ledgerLegs: {
    id: string;
    ledger_account_id: string;
    account_type: string;
    user_id: string | null;
    direction: string;
    amount_cents: string;
    balance_before_cents: string;
    balance_after_cents: string;
    created_at: string;
  }[];
  ach: { plaidTransferId: string; institutionName: string | null; accountMask: string | null; plaidItemId: string | null; settledAt: string | null } | null;
  sender: Party | null;
  recipient: Party | null;
  origin: { ipAddress: string | null; deviceIdentifier: string | null; devicePlatform: string | null; deviceLastAuthenticatedAt: string | null; deviceKeyFingerprint: string | null };
  related: { id: string; tx_type: string; status: string; amount_cents: string; created_at: string }[];
  flags: { id: string; rule: string; status: string; created_at: string }[];
  lifecycle: { action: string; actor_type: string; metadata: Record<string, unknown>; created_at: string }[];
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-all text-sm">{children ?? '—'}</dd>
    </div>
  );
}

function PartyCard({ title, p }: { title: string; p: Party | null }) {
  return (
    <div className="card">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {p ? (
        <dl className="grid grid-cols-2 gap-2">
          <Field label="User">
            <Link className="text-blue-700 hover:underline" href={`/users/${p.id}`}>
              {p.handle ? `@${p.handle}` : p.id}
            </Link>
          </Field>
          <Field label="Phone">{p.phone}</Field>
          <Field label="Legal name">{p.name}</Field>
          <Field label="KYC">
            <span className={badgeClass(p.kycStatus)}>{p.kycStatus}</span>
          </Field>
          <Field label="Tier">
            <span className={badgeClass(p.tier)}>{p.tier}</span>
          </Field>
        </dl>
      ) : (
        <p className="text-sm text-slate-500">System account (ACH clearing)</p>
      )}
    </div>
  );
}

/** Transaction Trace Inspector (spec §5). Opening this page writes ADMIN_VIEW_TX to the audit log. */
export default async function TracePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = await api<Trace>(`/admin/transactions/${id}`);
  const tx = t.transaction;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Link href="/transactions" className="text-sm text-slate-500 hover:underline">
          ← Transactions
        </Link>
        <h1 className="text-lg font-semibold">
          {tx.type} {usd(tx.amountCents)}
        </h1>
        <span className={badgeClass(tx.status)}>{tx.status}</span>
      </div>

      <div className="card">
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label="Transaction id">
            <span className="mono">{tx.id}</span>
          </Field>
          <Field label="Idempotency key">
            <span className="mono">{tx.idempotencyKey}</span>
          </Field>
          <Field label="Created">{dt(tx.createdAt)}</Field>
          <Field label="Settled">{dt(tx.settledAt)}</Field>
          <Field label="Memo">{tx.note}</Field>
          <Field label="Failure reason">{tx.failureReason}</Field>
          {tx.reversesTransactionId && (
            <Field label="Reverses">
              <Link className="mono text-blue-700 hover:underline" href={`/transactions/${tx.reversesTransactionId}`}>
                {tx.reversesTransactionId}
              </Link>
            </Field>
          )}
        </dl>
      </div>

      <div className="card overflow-x-auto">
        <h2 className="mb-2 text-sm font-semibold">(1) Double-entry ledger lines</h2>
        {t.ledgerLegs.length === 0 ? (
          <p className="text-sm text-slate-500">No ledger lines yet: funds move only when the ACH settles.</p>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Direction</th>
                <th>Account</th>
                <th className="text-right">Amount</th>
                <th className="text-right">Balance before</th>
                <th className="text-right">Balance after</th>
                <th>Entry id</th>
              </tr>
            </thead>
            <tbody>
              {t.ledgerLegs.map((l) => (
                <tr key={l.id}>
                  <td className="font-medium">{l.direction}</td>
                  <td>
                    {l.account_type}
                    <div className="mono text-slate-500">{l.ledger_account_id}</div>
                  </td>
                  <td className="text-right tabular-nums">{usd(l.amount_cents)}</td>
                  <td className="text-right tabular-nums">{usd(l.balance_before_cents)}</td>
                  <td className="text-right tabular-nums">{usd(l.balance_after_cents)}</td>
                  <td className="mono">{l.id}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="card">
          <h2 className="mb-2 text-sm font-semibold">(2) Plaid transfer / ACH</h2>
          {t.ach ? (
            <dl className="grid grid-cols-2 gap-2">
              <Field label="Plaid transfer id">
                <span className="mono">{t.ach.plaidTransferId}</span>
              </Field>
              <Field label="Bank">
                {t.ach.institutionName} ••{t.ach.accountMask}
              </Field>
              <Field label="Plaid item">
                <span className="mono">{t.ach.plaidItemId}</span>
              </Field>
              <Field label="ACH settled">{dt(t.ach.settledAt)}</Field>
            </dl>
          ) : (
            <p className="text-sm text-slate-500">Not an ACH transaction.</p>
          )}
        </div>
        <div className="card">
          <h2 className="mb-2 text-sm font-semibold">(4) Origin</h2>
          <dl className="grid grid-cols-2 gap-2">
            <Field label="IP address">{t.origin.ipAddress}</Field>
            <Field label="Device">
              {t.origin.devicePlatform} <span className="mono">{t.origin.deviceIdentifier}</span>
            </Field>
            <Field label="Device key fingerprint (SHA-256)">
              <span className="mono">{t.origin.deviceKeyFingerprint}</span>
            </Field>
            <Field label="Device last biometric auth">{dt(t.origin.deviceLastAuthenticatedAt)}</Field>
          </dl>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <PartyCard title="(3) Sender" p={t.sender} />
        <PartyCard title="(3) Recipient" p={t.recipient} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="card">
          <h2 className="mb-2 text-sm font-semibold">Lifecycle</h2>
          <ol className="space-y-1 text-sm">
            {t.lifecycle.map((e, i) => (
              <li key={i}>
                <span className="text-slate-500">{dt(e.created_at)}</span> · <strong>{e.action}</strong> <span className="text-xs text-slate-500">({e.actor_type})</span>
              </li>
            ))}
            {t.lifecycle.length === 0 && <li className="text-slate-500">No events recorded.</li>}
          </ol>
        </div>
        <div className="card">
          <h2 className="mb-2 text-sm font-semibold">Related & flags</h2>
          <ul className="space-y-1 text-sm">
            {t.related
              .filter((r) => r.id !== tx.id)
              .map((r) => (
                <li key={r.id}>
                  <Link className="text-blue-700 hover:underline" href={`/transactions/${r.id}`}>
                    {r.tx_type} {usd(r.amount_cents)}
                  </Link>{' '}
                  <span className={badgeClass(r.status)}>{r.status}</span>
                </li>
              ))}
            {t.flags.map((f) => (
              <li key={f.id}>
                <Link href="/flags" className="text-blue-700 hover:underline">
                  AML flag {f.rule}
                </Link>{' '}
                <span className={badgeClass(f.status)}>{f.status}</span>
              </li>
            ))}
            {t.related.filter((r) => r.id !== tx.id).length === 0 && t.flags.length === 0 && <li className="text-slate-500">None.</li>}
          </ul>
        </div>
      </div>
    </div>
  );
}
