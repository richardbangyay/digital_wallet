import { API_BASE_URL } from '../config';
import { getAccessToken } from './tokenStore';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
  }
}

type Listener = () => void;
const sessionExpiredListeners = new Set<Listener>();

/** Fired whenever the server answers SESSION_EXPIRED / INVALID_TOKEN, so the app can lock immediately. */
export function onSessionExpired(fn: Listener): () => void {
  sessionExpiredListeners.add(fn);
  return () => sessionExpiredListeners.delete(fn);
}

interface RequestOptions {
  idempotencyKey?: string;
  auth?: boolean;
}

async function request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<{ data: T }> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getAccessToken();
  if (token && opts.auth !== false) headers.Authorization = `Bearer ${token}`;
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;

  const res = await fetch(`${API_BASE_URL}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const code = json?.error ?? 'HTTP_' + res.status;
    if (res.status === 401 && (code === 'SESSION_EXPIRED' || code === 'INVALID_TOKEN')) {
      sessionExpiredListeners.forEach((l) => l());
    }
    throw new ApiError(res.status, code, json?.message, json?.details);
  }
  return { data: json as T };
}

/** Small axios-like client (`const { data } = await api.post(...)`), matching the spec's code samples. */
export const api = {
  get: <T = any>(path: string, opts?: RequestOptions) => request<T>('GET', path, undefined, opts),
  post: <T = any>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('POST', path, body ?? {}, opts),
  patch: <T = any>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PATCH', path, body ?? {}, opts),
};

// ---- API types (mirror apps/api responses)

export interface User {
  id: string;
  phoneE164: string;
  handle: string | null;
  fullName: string | null;
  email: string | null;
  tier: 'TIER_0_UNVERIFIED' | 'TIER_1_VERIFIED' | 'SUSPENDED';
  kycStatus: 'NOT_STARTED' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'NEEDS_REVIEW';
}

export interface WalletSummary {
  tier: User['tier'];
  kycStatus: User['kycStatus'];
  canMoveMoney: boolean;
  balanceCents: number;
  currency: string;
}

export interface Tx {
  id: string;
  type: 'CASH_IN' | 'P2P_TRANSFER' | 'CASH_OUT' | 'MERCHANT_QR' | 'REVERSAL';
  status: 'PENDING' | 'POSTED' | 'FAILED' | 'REVERSED';
  amountCents: number;
  direction?: 'IN' | 'OUT';
  note: string | null;
  createdAt: string;
  counterparty?: { handle: string | null; fullName: string | null } | null;
}

export interface BankAccount {
  id: string;
  institutionName: string | null;
  mask: string | null;
  status: string;
}
