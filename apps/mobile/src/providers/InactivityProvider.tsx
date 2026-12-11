import React, { useCallback, useEffect, useRef } from 'react';
import { AppState, type AppStateStatus, PanResponder, View } from 'react-native';
import { IDLE_TIMEOUT_MS } from '../config';
import { clearInMemoryTokens, notifyBackendLogout } from '../services/auth';

/**
 * Spec §4A: 3-minute inactivity & background auto-logoff.
 * Tracks BOTH on-screen touch inactivity and time spent in the background (JS timers pause when the OS
 * suspends the app). The server enforces the same 180s window independently, so a tampered client gains nothing.
 */
export const InactivityProvider: React.FC<{ onSessionExpired: () => void; children: React.ReactNode }> = ({ onSessionExpired, children }) => {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backgroundTimestampRef = useRef<number | null>(null);
  const expiredRef = useRef(onSessionExpired);
  expiredRef.current = onSessionExpired;

  const triggerAutoLogoff = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    await notifyBackendLogout(); // Explicitly deletes the Redis session key
    clearInMemoryTokens();
    expiredRef.current(); // Routes the user immediately to the biometric lock screen
  }, []);

  const resetTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(triggerAutoLogoff, IDLE_TIMEOUT_MS);
  }, [triggerAutoLogoff]);

  // Capture every touch across the app without blocking child interactions.
  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponderCapture: () => {
        resetTimer();
        return false;
      },
    }),
  ).current;

  useEffect(() => {
    resetTimer();
    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'background' || nextState === 'inactive') {
        backgroundTimestampRef.current = Date.now();
        if (timerRef.current) clearTimeout(timerRef.current);
      } else if (nextState === 'active') {
        if (backgroundTimestampRef.current && Date.now() - backgroundTimestampRef.current >= IDLE_TIMEOUT_MS) {
          void triggerAutoLogoff();
        } else {
          resetTimer();
        }
        backgroundTimestampRef.current = null;
      }
    });
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      subscription.remove();
    };
  }, [resetTimer, triggerAutoLogoff]);

  return (
    <View style={{ flex: 1 }} {...panResponder.panHandlers}>
      {children}
    </View>
  );
};
