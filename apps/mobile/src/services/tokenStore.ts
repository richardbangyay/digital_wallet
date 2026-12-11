/**
 * The access token lives in memory only. It is never written to disk: after a restart or the 3-minute
 * auto-logoff the user re-authenticates with biometrics, which mints a fresh server session.
 */
let accessToken: string | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}
