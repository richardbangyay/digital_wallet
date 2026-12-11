import Constants from 'expo-constants';

/**
 * API base URL. Set `expo.extra.apiBaseUrl` in app.json (or EXPO_PUBLIC_API_BASE_URL at build time).
 * Android emulators reach the host machine at http://10.0.2.2:4000.
 */
export const API_BASE_URL: string =
  process.env.EXPO_PUBLIC_API_BASE_URL ?? (Constants.expoConfig?.extra?.apiBaseUrl as string | undefined) ?? 'http://localhost:4000';

/** Must match the server's SESSION_IDLE_TIMEOUT_SECONDS (spec: 3 minutes). */
export const IDLE_TIMEOUT_MS = 3 * 60 * 1000;
