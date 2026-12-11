'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError, apiLogin, SESSION_COOKIE } from './api';

export interface ActionState {
  error?: string;
  ok?: string;
}

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

export async function loginAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const out = await apiLogin({ email: field(form, 'email'), password: String(form.get('password') ?? ''), totpCode: field(form, 'totpCode') });
    (await cookies()).set(SESSION_COOKIE, out.accessToken, {
      httpOnly: true,
      // Secure by default in production builds. The local Docker stack serves plain http://localhost, where some
      // browsers (Safari) drop Secure cookies, so it sets ADMIN_COOKIE_SECURE=false.
      secure: process.env.ADMIN_COOKIE_SECURE ? process.env.ADMIN_COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
      maxAge: 12 * 60 * 60,
    });
  } catch (err) {
    if (err instanceof ApiError) {
      if (process.env.NODE_ENV !== 'production') console.warn(`[login] API rejected sign-in: ${err.status} ${err.code}. The API terminal says which field was wrong.`);
      return { error: err.code === 'LOGIN_RATE_LIMITED' ? 'Too many attempts. Try again later.' : 'Invalid email, password or authenticator code.' };
    }
    return { error: 'Could not reach the API.' };
  }
  redirect('/');
}

export async function logoutAction() {
  await api('/admin/auth/logout', { method: 'POST' }).catch(() => undefined);
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/login');
}

async function run(path: string, body: unknown, revalidate: string, okMessage: string): Promise<ActionState> {
  try {
    await api(path, { method: 'POST', body: JSON.stringify(body) });
  } catch (err) {
    if (err instanceof ApiError) return { error: `${err.code}${err.message && err.message !== err.code ? `: ${err.message}` : ''}` };
    throw err;
  }
  revalidatePath(revalidate);
  return { ok: okMessage };
}

export async function freezeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = field(form, 'userId');
  return run(`/admin/users/${id}/freeze`, { reason: field(form, 'reason') }, `/users/${id}`, 'Account frozen and sessions revoked.');
}

export async function unfreezeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = field(form, 'userId');
  return run(`/admin/users/${id}/unfreeze`, { reason: field(form, 'reason') }, `/users/${id}`, 'Account unfrozen.');
}

export async function kycReviewAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = field(form, 'userId');
  return run(`/admin/users/${id}/kyc-review`, { decision: field(form, 'decision'), reason: field(form, 'reason') }, `/users/${id}`, 'KYC decision recorded.');
}

export async function resolveFlagAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = field(form, 'flagId');
  return run(`/admin/flags/${id}/resolve`, { status: field(form, 'status'), note: field(form, 'note') }, '/flags', 'Flag updated.');
}
