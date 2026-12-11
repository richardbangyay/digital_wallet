'use client';

import { useActionState, useRef } from 'react';
import { loginAction } from '@/lib/actions';
import type { DevLogin } from '@/lib/api';

export function LoginForm({ devLogin }: { devLogin?: DevLogin | null }) {
  const [state, action, pending] = useActionState(loginAction, {});
  const formRef = useRef<HTMLFormElement>(null);

  // Overwrites whatever the browser's password manager autofilled with the local test admin.
  function fillTestAdmin() {
    const form = formRef.current;
    if (!form || !devLogin) return;
    (form.elements.namedItem('email') as HTMLInputElement).value = devLogin.email;
    (form.elements.namedItem('password') as HTMLInputElement).value = devLogin.password;
    (form.elements.namedItem('totpCode') as HTMLInputElement).value = devLogin.code;
  }

  return (
    <form ref={formRef} action={action} className="flex flex-col gap-3">
      {devLogin && (
        <div className="rounded border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
          <p className="font-medium">Local development: test admin</p>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 font-mono text-xs">
            <dt>Email</dt>
            <dd className="break-all">{devLogin.email}</dd>
            <dt>Password</dt>
            <dd className="break-all">{devLogin.password}</dd>
            <dt>Code</dt>
            <dd>{devLogin.code}</dd>
          </dl>
          <button type="button" className="btn mt-2 w-full justify-center" onClick={fillTestAdmin}>
            Fill in test admin
          </button>
        </div>
      )}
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
