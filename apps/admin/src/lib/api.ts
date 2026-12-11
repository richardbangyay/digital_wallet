import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

export const SESSION_COOKIE = 'pw_admin';
export const API_BASE_URL = process.env.API_BASE_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export async function sessionToken(): Promise<string> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) redirect('/login');
  return token;
}

/**
 * Server-side fetch to the PulseWallet API with the admin's bearer token from an httpOnly cookie.
 * The token never reaches browser JavaScript. Expired or invalid sessions bounce to /login.
 */
export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await sessionToken();
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  });
  if (res.status === 401) redirect('/login?expired=1');
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? 'API_ERROR', body.message);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export async function apiLogin(body: { email: string; password: string; totpCode: string }) {
  const res = await fetch(`${API_BASE_URL}/admin/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'LOGIN_FAILED', data.message);
  return data as { accessToken: string; admin: { id: string; email: string; role: string }; idleTimeoutSeconds: number };
}

export interface DevLogin {
  email: string;
  password: string;
  code: string;
}

/**
 * The local test admin's sign-in details, when the API offers them (only in local development with
 * DEV_ADMIN_* and ADMIN_DEV_FIXED_TOTP set; the API answers 404 otherwise, and in production the route doesn't exist).
 */
export async function devLoginHint(): Promise<DevLogin | null> {
  try {
    const res = await fetch(`${API_BASE_URL}/dev/admin-login`, { cache: 'no-store', signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<DevLogin>;
    return data.email && data.password && data.code ? { email: data.email, password: data.password, code: data.code } : null;
  } catch {
    return null;
  }
}

export type AdminRole = 'AUDITOR' | 'COMPLIANCE_OPS' | 'SUPER_ADMIN';
export interface AdminMe {
  id: string;
  role: AdminRole;
}

export const canOperate = (me: AdminMe) => me.role === 'COMPLIANCE_OPS' || me.role === 'SUPER_ADMIN';
