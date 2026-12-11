import React, { useState } from 'react';
import { enrollDeviceBiometrics } from '../services/biometrics';
import { getDeviceId, markEnrolled } from '../services/device';
import { useSession } from '../providers/SessionProvider';
import { Body, Button, ErrorText, Screen, Title, errorMessage } from '../components/ui';

/**
 * Onboarding step 3: immediately after OTP, create a hardware-backed keypair (Secure Enclave / Android
 * Keystore) and register the public key with the backend.
 */
export function BiometricEnrollScreen() {
  const session = useSession();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const enroll = async () => {
    setError(undefined);
    setLoading(true);
    try {
      await enrollDeviceBiometrics(await getDeviceId());
      await markEnrolled(true);
      await session.activate();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen>
      <Title>Turn on Face ID / fingerprint</Title>
      <Body>
        PulseWallet signs you in with a key that lives in your phone’s secure hardware and only unlocks with your face or fingerprint.
      </Body>
      <Body muted>For your security the app signs you out after 3 minutes of inactivity; you’ll unlock again with biometrics.</Body>
      <ErrorText>{error}</ErrorText>
      <Button title="Enable biometrics" onPress={enroll} loading={loading} />
    </Screen>
  );
}
