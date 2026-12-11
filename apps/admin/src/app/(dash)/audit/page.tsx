import Link from 'next/link';
import { api } from '@/lib/api';
import { dt } from '@/lib/format';

interface Entry {
  id: string;
  actor_id: string | null;
  actor_type: string;
  action: string;
  entity_type: string;
  entity_id: string;
  ip_address: string | null;
  user_agent: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}
type Search = { entityType?: string; entityId?: string; actorId?: string; action?: string; page?: string };

/** Immutable audit log, including the "audit of the auditors" (ADMIN_* actions). */
export default async function AuditPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (v) qs.set(k, v);
  const data = await api<{ items: Entry[]; pageSize: number }>(`/admin/audit-logs?${qs}`);
  const page = Number(sp.page ?? 0);
  const pageLink = (p: number) => {
    const n = new URLSearchParams(qs);
    n.set('page', String(p));
    return `/audit?${n}`;
  };
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold">Audit log</h1>
      <form className="card flex flex-wrap items-end gap-3 text-sm" method="get">
        <label className="flex flex-col gap-1">
          Action
          <input className="input" name="action" placeholder="e.g. ADMIN_VIEW_TX" defaultValue={sp.action} />
        </label>
        <label className="flex flex-col gap-1">
          Entity type
          <input className="input" name="entityType" placeholder="USER, TRANSACTION…" defaultValue={sp.entityType} />
        </label>
        <label className="flex flex-col gap-1">
          Entity id
          <input className="input w-80" name="entityId" defaultValue={sp.entityId} />
        </label>
        <label className="flex flex-col gap-1">
          Actor id
          <input className="input w-80" name="actorId" defaultValue={sp.actorId} />
        </label>
        <button className="btn">Filter</button>
      </form>
      <div className="card overflow-x-auto p-0">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>When</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Entity</th>
              <th>IP</th>
              <th>Metadata</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((e) => (
              <tr key={e.id}>
                <td className="mono">{e.id}</td>
                <td className="whitespace-nowrap">{dt(e.created_at)}</td>
                <td>
                  {e.actor_type}
                  {e.actor_id && <div className="mono text-slate-500">{e.actor_id.slice(0, 8)}…</div>}
                </td>
                <td className="font-medium">{e.action}</td>
                <td>
                  {e.entity_type}
                  <div className="mono text-slate-500">
                    {e.entity_type === 'TRANSACTION' && e.entity_id !== '*' ? (
                      <Link className="text-blue-700 hover:underline" href={`/transactions/${e.entity_id}`}>
                        {e.entity_id.slice(0, 8)}…
                      </Link>
                    ) : e.entity_type === 'USER' && e.entity_id !== '*' ? (
                      <Link className="text-blue-700 hover:underline" href={`/users/${e.entity_id}`}>
                        {e.entity_id.slice(0, 8)}…
                      </Link>
                    ) : (
                      e.entity_id
                    )}
                  </div>
                </td>
                <td className="mono">{e.ip_address ?? '—'}</td>
                <td>
                  <code className="mono block max-w-md truncate" title={JSON.stringify(e.metadata)}>
                    {JSON.stringify(e.metadata)}
                  </code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex gap-2">
        {page > 0 && (
          <Link className="btn-secondary" href={pageLink(page - 1)}>
            Newer
          </Link>
        )}
        {data.items.length === data.pageSize && (
          <Link className="btn-secondary" href={pageLink(page + 1)}>
            Older
          </Link>
        )}
      </div>
    </div>
  );
}
