import Link from 'next/link';
import { api, type AdminMe } from '@/lib/api';
import { logoutAction } from '@/lib/actions';

const NAV = [
  { href: '/', label: 'Overview' },
  { href: '/transactions', label: 'Transactions' },
  { href: '/users', label: 'Users' },
  { href: '/flags', label: 'AML flags' },
  { href: '/audit', label: 'Audit log' },
  { href: '/exports', label: 'Exports' },
];

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  const me = await api<AdminMe>('/admin/me');
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center gap-6 px-4 py-3">
          <span className="font-semibold">PulseWallet Admin</span>
          <nav className="flex gap-4 text-sm">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className="text-slate-600 hover:text-slate-900">
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium">{me.role}</span>
            <form action={logoutAction}>
              <button className="btn-secondary">Sign out</button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl p-4">{children}</main>
    </div>
  );
}
