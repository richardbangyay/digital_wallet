import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { api } from '../services/api';
import { notifyBackendLogout } from '../services/auth';
import { formatCents } from '../lib/money';
import { useSession } from '../providers/SessionProvider';
import { Body, Button, Card, ErrorText, Field, Screen, Title, colors, errorMessage } from '../components/ui';

interface FeesLimits {
  fees: Record<string, { flatCents: number; percentBps: number; description: string }>;
  limits: { TIER_1_VERIFIED: Record<string, { perTxMin: number; perTxMax: number; daily: number; monthly: number } | number> };
}

/** Profile details + fees & limits, available even in view-only (TIER_0) mode. */
export function ProfileScreen() {
  const session = useSession();
  const user = session.user;
  const [handle, setHandle] = useState(user?.handle ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [fl, setFl] = useState<FeesLimits | null>(null);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.get<FeesLimits>('/wallet/fees-limits').then((r) => setFl(r.data)).catch(() => undefined);
  }, []);

  const save = async () => {
    setError(undefined);
    setSaved(false);
    try {
      await api.patch('/me', { ...(handle ? { handle } : {}), ...(email ? { email } : {}) });
      await session.refreshUser();
      setSaved(true);
    } catch (err) {
      const e = err as { code?: string };
      setError(e.code === 'HANDLE_OR_EMAIL_TAKEN' ? 'That handle or email is already taken.' : errorMessage(err));
    }
  };

  return (
    <Screen>
      <Title>Profile</Title>
      <Card>
        <Body>{user?.fullName ?? 'Name appears after identity verification'}</Body>
        <Body muted>{user?.phoneE164}</Body>
        <Body muted>Status: {user?.tier === 'TIER_1_VERIFIED' ? 'Verified' : user?.tier === 'SUSPENDED' ? 'Frozen' : 'Not verified yet'}</Body>
      </Card>
      <Field label="Handle" value={handle} onChangeText={(t) => setHandle(t.replace(/^@/, ''))} autoCapitalize="none" autoCorrect={false} placeholder="yourname" />
      <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
      <ErrorText>{error}</ErrorText>
      {saved && <Text style={{ color: colors.success }}>Saved.</Text>}
      <Button title="Save" onPress={save} />

      <Title>Fees & limits</Title>
      {fl && (
        <Card>
          {Object.entries(fl.fees).map(([k, f]) => (
            <Body key={k}>
              {f.description}: {f.flatCents === 0 && f.percentBps === 0 ? 'Free' : `${formatCents(f.flatCents)} + ${f.percentBps / 100}%`}
            </Body>
          ))}
          <View style={{ height: 8 }} />
          {(['cashIn', 'cashOut', 'p2p'] as const).map((k) => {
            const l = fl.limits.TIER_1_VERIFIED[k] as { daily: number; monthly: number };
            const label = k === 'cashIn' ? 'Add cash' : k === 'cashOut' ? 'Cash out' : 'Send';
            return (
              <Body key={k} muted>
                {label}: {formatCents(l.daily)} per day · {formatCents(l.monthly)} per 30 days
              </Body>
            );
          })}
        </Card>
      )}
      <Button
        title="Lock now"
        variant="secondary"
        onPress={async () => {
          await notifyBackendLogout();
          session.lock();
        }}
      />
      <Button title="Sign out of this device" variant="danger" onPress={() => void notifyBackendLogout().then(session.signOutCompletely)} />
    </Screen>
  );
}
