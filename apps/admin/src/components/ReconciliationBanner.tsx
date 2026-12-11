import { usd } from '@/lib/format';

export interface Reconciliation {
  ok: boolean;
  totalDebitsCents: string;
  totalCreditsCents: string;
  discrepancyCents: string;
  entryCount: number;
  netCachedBalanceCents: string;
  balancesByAccountType: Record<string, string>;
  unbalancedTransactions: { transaction_id: string; imbalance: string }[];
  cachedBalanceDrift: { id: string; account_type: string; cached_balance_cents: string; ledger_balance_cents: string }[];
  checkedAt: string;
}

/** Ledger Reconciliation Widget (spec §5): ΣDEBITS = ΣCREDITS across the whole ledger. */
export function ReconciliationBanner({ r }: { r: Reconciliation }) {
  return (
    <div className={`card ${r.ok ? 'border-emerald-300 bg-emerald-50' : 'border-red-400 bg-red-50'}`}>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <strong className={r.ok ? 'text-emerald-800' : 'text-red-800'}>
          {r.ok ? 'Ledger reconciled: 0 discrepancy' : `LEDGER DISCREPANCY: ${usd(r.discrepancyCents)}`}
        </strong>
        <span className="text-sm">Σ debits {usd(r.totalDebitsCents)}</span>
        <span className="text-sm">Σ credits {usd(r.totalCreditsCents)}</span>
        <span className="text-sm">{r.entryCount.toLocaleString()} entries</span>
        <span className="text-sm">User wallets {usd(r.balancesByAccountType.USER_WALLET ?? '0')}</span>
        <span className="text-sm">ACH clearing {usd(r.balancesByAccountType.SYSTEM_CLEARING_ACH ?? '0')}</span>
        <span className="ml-auto text-xs text-slate-500">checked {new Date(r.checkedAt).toLocaleTimeString()}</span>
      </div>
      {!r.ok && (
        <ul className="mt-2 list-disc pl-5 text-sm text-red-800">
          {r.unbalancedTransactions.map((t) => (
            <li key={t.transaction_id}>
              Unbalanced transaction {t.transaction_id}: {usd(t.imbalance)}
            </li>
          ))}
          {r.cachedBalanceDrift.map((d) => (
            <li key={d.id}>
              {d.account_type} {d.id}: cached {usd(d.cached_balance_cents)} ≠ ledger {usd(d.ledger_balance_cents)}
            </li>
          ))}
          {r.netCachedBalanceCents !== '0' && <li>Net of all cached balances is {usd(r.netCachedBalanceCents)} (should be $0.00)</li>}
        </ul>
      )}
    </div>
  );
}
