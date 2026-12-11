/** Compliance exports (spec §5). The download goes through /exports/download so the token stays server-side. */
export default function ExportsPage() {
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <h1 className="text-lg font-semibold">Compliance exports</h1>
      <form className="card grid grid-cols-2 gap-3 text-sm" method="get" action="/exports/download">
        <label className="flex flex-col gap-1">
          From
          <input className="input" type="date" name="from" required />
        </label>
        <label className="flex flex-col gap-1">
          To
          <input className="input" type="date" name="to" required />
        </label>
        <label className="flex flex-col gap-1">
          Transaction type
          <select className="input" name="txType" defaultValue="">
            <option value="">All</option>
            {['CASH_IN', 'P2P_TRANSFER', 'CASH_OUT', 'MERCHANT_QR', 'REVERSAL'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          KYC tier (sender or recipient)
          <select className="input" name="tier" defaultValue="">
            <option value="">All</option>
            {['TIER_0_UNVERIFIED', 'TIER_1_VERIFIED', 'SUSPENDED'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Minimum amount (USD), e.g. 3000 for the velocity threshold
          <input className="input" type="number" name="minUsd" min="0" step="0.01" />
        </label>
        <label className="flex flex-col gap-1">
          Format
          <select className="input" name="format" defaultValue="csv">
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
          </select>
        </label>
        <div className="col-span-2 flex items-center gap-3">
          <button className="btn">Download</button>
          <span className="text-xs text-slate-500">
            Each file is HMAC-SHA256 signed (X-Export-Signature response header) and the export is recorded in the audit log.
          </span>
        </div>
      </form>
    </div>
  );
}
