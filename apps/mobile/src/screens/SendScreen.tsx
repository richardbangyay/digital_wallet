import React, { useMemo, useState } from 'react';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { api, type Tx } from '../services/api';
import { newIdempotencyKey } from '../services/device';
import { formatCents, parseDollarsToCents } from '../lib/money';
import { Body, Button, ErrorText, Field, Screen, Title, errorMessage } from '../components/ui';
import type { AppStackParams } from '../navigation';

/** Venmo-style P2P: pay by @handle or phone number with an optional memo. */
export function SendScreen({ navigation }: NativeStackScreenProps<AppStackParams, 'Send'>) {
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const cents = parseDollarsToCents(amount);
  // One key per payment intent: a retry after a network error re-sends the same key, so the server
  // can never charge twice. A new key is minted only when the payment details change.
  const idempotencyKey = useMemo(() => newIdempotencyKey(), [recipient, cents, note]);

  const send = async () => {
    if (!cents) return;
    setError(undefined);
    setLoading(true);
    try {
      const { data } = await api.post<Tx>('/wallet/p2p', { recipient: recipient.trim(), amountCents: cents, note: note.trim() || null }, { idempotencyKey });
      navigation.replace('Receipt', { title: 'Payment sent', amountCents: data.amountCents, detail: recipient.trim() });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen>
      <Title>Send money</Title>
      <Field label="To" value={recipient} onChangeText={setRecipient} autoCapitalize="none" autoCorrect={false} placeholder="@handle or +14155550123" />
      <Field label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="$0.00" />
      <Field label="What’s it for?" value={note} onChangeText={setNote} maxLength={280} placeholder="🍕 Pizza night" />
      {cents && <Body muted>You’ll send {formatCents(cents)}. P2P payments are free.</Body>}
      <ErrorText>{error}</ErrorText>
      <Button title="Pay" onPress={send} loading={loading} disabled={!cents || recipient.trim().length < 2} />
    </Screen>
  );
}
