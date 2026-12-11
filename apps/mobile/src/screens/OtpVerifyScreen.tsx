import React, { useState } from 'react';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { requestOtp, verifyOtp } from '../services/auth';
import { getDeviceId, isEnrolled, rememberPhone } from '../services/device';
import { useSession } from '../providers/SessionProvider';
import { Body, Button, ErrorText, Field, Screen, Title, errorMessage } from '../components/ui';
import type { AuthStackParams } from '../navigation';

/** Onboarding step 2: OTP verification. New users are registered as TIER_0_UNVERIFIED by the backend. */
export function OtpVerifyScreen({ route }: NativeStackScreenProps<AuthStackParams, 'OtpVerify'>) {
  const { phoneE164 } = route.params;
  const session = useSession();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    setError(undefined);
    setLoading(true);
    try {
      const deviceId = await getDeviceId();
      const res = await verifyOtp(phoneE164, code, deviceId);
      await rememberPhone(phoneE164);
      if (res.biometricEnrollmentRequired || !(await isEnrolled())) session.setEnrolling(phoneE164);
      else await session.activate();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen>
      <Title>Enter your code</Title>
      <Body muted>Sent to {phoneE164}. It expires in 5 minutes; you have 3 attempts.</Body>
      <Field
        label="6-digit code"
        value={code}
        onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        autoComplete="sms-otp"
        textContentType="oneTimeCode"
        maxLength={6}
      />
      <ErrorText>{error}</ErrorText>
      <Button title="Verify" onPress={submit} loading={loading} disabled={code.length !== 6} />
      <Button title="Resend code" variant="secondary" onPress={() => requestOtp(phoneE164).catch((e) => setError(errorMessage(e)))} />
    </Screen>
  );
}
