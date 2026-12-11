import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { api, type BankAccount, type Tx } from '../services/api';
import { newIdempotencyKey } from '../services/device';
import { formatCents, parseDollarsToCents } from '../lib/money';
import { handleAddCashPress } from './AddCashButton';
import { Body, Button, ErrorText, Field, Screen, Title, colors, errorMessage } from '../components/ui';
import type { AppStackParams } from '../navigation';

/** Cash-in (ACH debit from your bank) and cash-out (ACH credit to your bank). Step C of onboarding. */
export function BankTransferScreen({ route, navigation }: NativeStackScreenProps<AppStackParams, 'BankTransfer'>) {
  const { mode } = route.params;
  const [banks, setBanks] = useState<BankAccount[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [linking, setLinking] = useState(false);
  const cents = parseDollarsToCents(amount);
  const idempotencyKey = useMemo(() => newIdempotencyKey(), [selected, cents]);

  const loadBanks = useCallback(async () => {
    const { data } = await api.get<BankAccount[]>('/wallet/bank-accounts');
    setBanks(data);
    setSelected((cur) => cur ?? data[0]?.id ?? null);
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadBanks().catch((e) => setError(errorMessage(e)));
    }, [loadBanks]),
  );

  const linkBank = async () => {
    setLinking(true);
    setError(undefined);
    try {
      await handleAddCashPress(); // KYC is approved, so this opens Plaid Link (auth + transfer)
      await loadBanks();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLinking(false);
    }
  };

  const submit = async () => {
    if (!cents || !selected) return;
    setLoading(true);
    setError(undefined);
    try {
      const { data } = await api.post<Tx>(mode === 'cashIn' ? '/wallet/cash-in' : '/wallet/cash-out', { plaidItemId: selected, amountCents: cents }, { idempotencyKey });
      navigation.replace('Receipt', {
        title: mode === 'cashIn' ? 'Transfer started' : 'Cash-out started',
        amountCents: data.amountCents,
        detail: mode === 'cashIn' ? 'Funds appear in your wallet when the bank transfer settles (1-3 business days).' : 'Funds arrive in your bank in 1-3 business days.',
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen>
      <Title>{mode === 'cashIn' ? 'Add cash' : 'Cash out'}</Title>
      <Body muted>{mode === 'cashIn' ? 'Move money from your bank into PulseWallet.' : 'Move money from PulseWallet to your bank.'}</Body>
      {banks.map((b) => (
        <Pressable
          key={b.id}
          onPress={() => setSelected(b.id)}
          style={{ padding: 14, borderRadius: 12, borderWidth: 2, borderColor: selected === b.id ? colors.primary : colors.border, backgroundColor: colors.card }}
        >
          <Text style={{ fontWeight: '600', color: colors.text }}>{b.institutionName ?? 'Bank account'}</Text>
          <Text style={{ color: colors.muted }}>Checking ••{b.mask}</Text>
        </Pressable>
      ))}
      <Button title={banks.length ? 'Link another bank' : 'Link a bank account'} variant="secondary" onPress={linkBank} loading={linking} />
      {banks.length > 0 && (
        <View style={{ gap: 16 }}>
          <Field label="Amount" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="$0.00" />
          {cents && <Body muted>{formatCents(cents)} · standard bank transfer, no fee</Body>}
        </View>
      )}
      <ErrorText>{error}</ErrorText>
      {banks.length > 0 && <Button title={mode === 'cashIn' ? 'Add cash' : 'Cash out'} onPress={submit} loading={loading} disabled={!cents || !selected} />}
    </Screen>
  );
}
