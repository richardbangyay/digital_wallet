import React, { useCallback, useEffect, useState } from 'react';
import { authenticateWithBiometrics } from '../services/biometrics';
import { getDeviceId } from '../services/device';
import { useSession } from '../providers/SessionProvider';
import { Body, Button, ErrorText, Screen, Title, errorMessage } from '../components/ui';

/** Biometric lock screen: shown on launch for enrolled devices and after the 3-minute auto-logoff. */
export function LockScreen() {
  const session = useSession();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const unlock = useCallback(async () => {
    if (!session.phoneE164) return;
    setError(undefined);
    setLoading(true);
    try {
      await authenticateWithBiometrics(session.phoneE164, await getDeviceId());
      await session.activate();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void unlock();
    // Prompt once on mount; the button retries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Screen>
      <Title>PulseWallet is locked</Title>
      <Body muted>Unlock with Face ID or your fingerprint.</Body>
      <ErrorText>{error}</ErrorText>
      <Button title="Unlock" onPress={unlock} loading={loading} />
      <Button title="Not you? Sign in with a phone number" variant="secondary" onPress={() => void session.signOutCompletely()} />
    </Screen>
  );
}
