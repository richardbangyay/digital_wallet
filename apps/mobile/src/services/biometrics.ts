import { Platform } from 'react-native';
import ReactNativeBiometrics from 'react-native-biometrics';
import { api } from './api';
import { setAccessToken } from './tokenStore';

const rnBiometrics = new ReactNativeBiometrics({ allowDeviceCredentials: false });

/**
 * Spec §4B. Never trust a local "biometric success" boolean: on rooted/jailbroken devices it can be hooked.
 * Instead the Secure Enclave / Android Keystore holds a private key that only signs after a successful
 * biometric prompt, and the server verifies the signature against the public key registered here.
 */

// Called immediately after OTP sign-up completes (onboarding step 3).
export async function enrollDeviceBiometrics(deviceId: string): Promise<void> {
  const { available } = await rnBiometrics.isSensorAvailable();
  if (!available) throw new Error('BIOMETRICS_UNAVAILABLE');

  const { publicKey } = await rnBiometrics.createKeys(); // base64 DER (SPKI), private key never leaves hardware
  await api.post('/auth/biometrics/enroll', {
    deviceId,
    platform: Platform.OS === 'ios' ? 'IOS' : 'ANDROID',
    publicKey,
  });
}

// Called on subsequent launches and after the 3-minute auto-logoff.
export async function authenticateWithBiometrics(phoneE164: string, deviceId: string): Promise<string> {
  // 1. Request a single-use cryptographic challenge (nonce) from the backend
  const {
    data: { challenge },
  } = await api.post<{ challenge: string }>('/auth/biometrics/challenge', { phoneE164, deviceId }, { auth: false });

  // 2. Prompt FaceID / fingerprint to sign the challenge using the hardware private key
  const { success, signature } = await rnBiometrics.createSignature({
    promptMessage: 'Unlock PulseWallet',
    payload: challenge,
  });
  if (!success || !signature) throw new Error('BIOMETRIC_CANCELLED');

  // 3. Backend verifies the signature against the stored public key and creates a fresh 180s session
  const {
    data: { accessToken },
  } = await api.post<{ accessToken: string }>('/auth/biometrics/verify', { phoneE164, deviceId, signature }, { auth: false });
  setAccessToken(accessToken);
  return accessToken;
}

export async function deleteDeviceKeys(): Promise<void> {
  await rnBiometrics.deleteKeys();
}
