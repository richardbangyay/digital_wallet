import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, onSessionExpired, type User } from '../services/api';
import { clearInMemoryTokens } from '../services/auth';
import { forgetUser, getRememberedPhone, isEnrolled } from '../services/device';

/**
 * App-level auth state machine:
 *   loading -> signedOut (no enrolled device)      -> PhoneEntry / OTP
 *           -> enrolling (OTP ok, no biometric key) -> BiometricEnroll
 *           -> locked    (enrolled, no session)     -> LockScreen (biometric unlock)
 *           -> active    (live 180s server session) -> wallet
 */
export type SessionStatus = 'loading' | 'signedOut' | 'enrolling' | 'locked' | 'active';

interface SessionContextValue {
  status: SessionStatus;
  phoneE164: string | null;
  user: User | null;
  setEnrolling: (phone: string) => void;
  activate: () => Promise<void>;
  lock: () => void;
  signOutCompletely: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [phoneE164, setPhone] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    (async () => {
      const [phone, enrolled] = await Promise.all([getRememberedPhone(), isEnrolled()]);
      setPhone(phone);
      setStatus(phone && enrolled ? 'locked' : 'signedOut');
    })();
  }, []);

  const lock = useCallback(() => {
    clearInMemoryTokens();
    setUser(null);
    setStatus((s) => (s === 'active' ? 'locked' : s));
  }, []);

  // Server says the session is gone (idle > 180s, frozen account, logout elsewhere): lock immediately.
  useEffect(() => onSessionExpired(lock), [lock]);

  const refreshUser = useCallback(async () => {
    const { data } = await api.get<User>('/me');
    setUser(data);
  }, []);

  const value = useMemo<SessionContextValue>(
    () => ({
      status,
      phoneE164,
      user,
      setEnrolling: (phone) => {
        setPhone(phone);
        setStatus('enrolling');
      },
      activate: async () => {
        await refreshUser();
        setStatus('active');
      },
      lock,
      signOutCompletely: async () => {
        clearInMemoryTokens();
        await forgetUser();
        setUser(null);
        setPhone(null);
        setStatus('signedOut');
      },
      refreshUser,
    }),
    [status, phoneE164, user, lock, refreshUser],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
