import Link from 'next/link';
import { api } from '@/lib/api';
import { badgeClass, dt, usd } from '@/lib/format';

interface UserRow {
  id: string;
  phone_e164: string;
  handle: string | null;
  full_name: string | null;
  email: string | null;
  tier: string;
  kyc_status: string;
  created_at: string;
  balance_cents: string | null;
}

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = '' } = await searchParams;
  const users = await api<UserRow[]>(`/admin/users?q=${encodeURIComponent(q)}`);
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold">Users</h1>
      <form className="card flex items-end gap-3 text-sm" method="get">
        <label className="flex flex-col gap-1">
          Phone, @handle, email, name or user id
          <input className="input w-96" name="q" defaultValue={q} autoFocus />
        </label>
        <button className="btn">Search</button>
        <span className="text-xs text-slate-500">Searches are recorded in the audit log.</span>
      </form>
      <div className="card overflow-x-auto p-0">
        <table className="data-table">
          <thead>
            <tr>
              <th>User</th>
              <th>Phone</th>
              <th>Email</th>
              <th>KYC</th>
              <th>Tier</th>
              <th className="text-right">Balance</th>
              <th>Joined</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>
                  <Link className="text-blue-700 hover:underline" href={`/users/${u.id}`}>
                    {u.full_name ?? (u.handle ? `@${u.handle}` : u.id.slice(0, 8))}
                  </Link>
                  {u.handle && u.full_name && <div className="text-xs text-slate-500">@{u.handle}</div>}
                </td>
                <td>{u.phone_e164}</td>
                <td>{u.email ?? '—'}</td>
                <td>
                  <span className={badgeClass(u.kyc_status)}>{u.kyc_status}</span>
                </td>
                <td>
                  <span className={badgeClass(u.tier)}>{u.tier}</span>
                </td>
                <td className="text-right tabular-nums">{u.balance_cents === null ? '—' : usd(u.balance_cents)}</td>
                <td className="whitespace-nowrap">{dt(u.created_at)}</td>
              </tr>
            ))}
            {users.length === 0 && (
              <tr>
                <td colSpan={7} className="py-6 text-center text-slate-500">
                  No users match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
