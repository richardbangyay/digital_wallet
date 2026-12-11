import { api } from './api';
import { getAccessToken, setAccessToken } from './tokenStore';

/** Deletes the Redis session server-side. Best effort: the server also expires it after 180s idle. */
export async function notifyBackendLogout(): Promise<void> {
  if (!getAccessToken()) return;
  try {
    await api.post('/auth/logout');
  } catch {
    // Already expired or offline: nothing else to do.
  }
}

export function clearInMemoryTokens(): void {
  setAccessToken(null);
}

export async function requestOtp(phoneE164: string) {
  const { data } = await api.post<{ sent: boolean; expiresInSeconds: number }>('/auth/otp/request', { phoneE164 }, { auth: false });
  return data;
}

export interface VerifyOtpResult {
  accessToken: string;
  isNewUser: boolean;
  biometricEnrollmentRequired: boolean;
  user: import('./api').User;
}

export async function verifyOtp(phoneE164: string, code: string, deviceId: string) {
  const { data } = await api.post<VerifyOtpResult>('/auth/otp/verify', { phoneE164, code, deviceId }, { auth: false });
  setAccessToken(data.accessToken);
  return data;
}
