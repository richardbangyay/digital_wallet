'use client';

import { useActionState } from 'react';
import { loginAction } from '@/lib/actions';

export function LoginForm() {
  const [state, action, pending] = useActionState(loginAction, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">
        Email
        <input className="input" name="email" type="email" autoComplete="username" required />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Password
        <input className="input" name="password" type="password" autoComplete="current-password" required />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Authenticator code
        <input className="input tracking-widest" name="totpCode" inputMode="numeric" pattern="\d{6}" maxLength={6} autoComplete="one-time-code" required />
      </label>
      {state.error && <p className="text-sm text-red-700">{state.error}</p>}
      <button className="btn justify-center" disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
