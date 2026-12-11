import { devLoginHint } from '@/lib/api';
import { LoginForm } from './LoginForm';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ expired?: string }> }) {
  const { expired } = await searchParams;
  const devLogin = await devLoginHint();
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="card w-full max-w-sm">
        <h1 className="mb-1 text-lg font-semibold">PulseWallet Admin</h1>
        <p className="mb-4 text-sm text-slate-500">Restricted to authorized compliance staff. All activity is audited.</p>
        {expired && <p className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-800">Your session expired after inactivity. Sign in again.</p>}
        <LoginForm devLogin={devLogin} />
      </div>
    </main>
  );
}
