import React, { useState } from 'react';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { requestOtp } from '../services/auth';
import { Body, Button, ErrorText, Field, Screen, Title, errorMessage } from '../components/ui';
import type { AuthStackParams } from '../navigation';

/** Onboarding step 1: E.164 mobile number entry. */
export function PhoneEntryScreen({ navigation }: NativeStackScreenProps<AuthStackParams, 'PhoneEntry'>) {
  const [phone, setPhone] = useState('+1');
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const valid = /^\+[1-9]\d{6,14}$/.test(phone);

  const submit = async () => {
    setError(undefined);
    setLoading(true);
    try {
      await requestOtp(phone);
      navigation.navigate('OtpVerify', { phoneE164: phone });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen>
      <Title>Welcome to PulseWallet</Title>
      <Body muted>Enter your mobile number. We’ll text you a 6-digit code.</Body>
      <Field
        label="Mobile number"
        value={phone}
        onChangeText={(t) => setPhone('+' + t.replace(/[^\d]/g, ''))}
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
        placeholder="+14155550123"
      />
      <ErrorText>{error}</ErrorText>
      <Button title="Send code" onPress={submit} loading={loading} disabled={!valid} />
    </Screen>
  );
}
