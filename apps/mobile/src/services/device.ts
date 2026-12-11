import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const DEVICE_ID_KEY = 'pw.deviceId';
const PHONE_KEY = 'pw.phoneE164';
const ENROLLED_KEY = 'pw.biometricsEnrolled';

const opts: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/**
 * A random per-install identifier, kept in the Keychain / Keystore-backed SecureStore with
 * THIS_DEVICE_ONLY so it is not restored onto another phone from a backup.
 */
export async function getDeviceId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(DEVICE_ID_KEY, opts);
  if (existing) return existing;
  const id = `dev-${Crypto.randomUUID()}`;
  await SecureStore.setItemAsync(DEVICE_ID_KEY, id, opts);
  return id;
}

/** Remembered so the lock screen can unlock with biometrics without retyping the phone number. */
export async function rememberPhone(phoneE164: string) {
  await SecureStore.setItemAsync(PHONE_KEY, phoneE164, opts);
}
export function getRememberedPhone() {
  return SecureStore.getItemAsync(PHONE_KEY, opts);
}

export async function markEnrolled(enrolled: boolean) {
  if (enrolled) await SecureStore.setItemAsync(ENROLLED_KEY, '1', opts);
  else await SecureStore.deleteItemAsync(ENROLLED_KEY, opts);
}
export async function isEnrolled() {
  return (await SecureStore.getItemAsync(ENROLLED_KEY, opts)) === '1';
}

/** "Not you?" on the lock screen: forget this phone and require OTP again. */
export async function forgetUser() {
  await SecureStore.deleteItemAsync(PHONE_KEY, opts);
  await markEnrolled(false);
}

export function newIdempotencyKey(): string {
  return Crypto.randomUUID();
}
