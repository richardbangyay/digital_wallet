import React, { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { api, type Tx, type WalletSummary } from '../services/api';
import { formatCents } from '../lib/money';
import { handleAddCashPress } from './AddCashButton';
import { Button, Card, ErrorText, colors, errorMessage } from '../components/ui';
import type { AppStackParams } from '../navigation';

const TX_LABEL: Record<Tx['type'], string> = {
  CASH_IN: 'Added from bank',
  CASH_OUT: 'Transfer to bank',
  P2P_TRANSFER: 'Payment',
  MERCHANT_QR: 'Merchant',
  REVERSAL: 'Reversal',
};

/** Onboarding step 4: the main dashboard. TIER_0 users see $0.00 and can explore, but not move money. */
export function WalletScreen({ navigation }: NativeStackScreenProps<AppStackParams, 'Wallet'>) {
  const [wallet, setWallet] = useState<WalletSummary | null>(null);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();
  const [addingCash, setAddingCash] = useState(false);

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const [w, t] = await Promise.all([api.get<WalletSummary>('/wallet'), api.get<{ items: Tx[] }>('/wallet/transactions?limit=25')]);
      setWallet(w.data);
      setTxs(t.data.items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const onAddCash = async () => {
    if (wallet?.canMoveMoney) return navigation.navigate('BankTransfer', { mode: 'cashIn' });
    setAddingCash(true);
    try {
      const res = await handleAddCashPress(); // Step A: Plaid Identity Verification
      await load();
      if (res.outcome === 'KYC_SUBMITTED') setError(undefined);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setAddingCash(false);
    }
  };

  const viewOnly = wallet && !wallet.canMoveMoney;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['bottom']}>
      <ScrollView
        contentContainerStyle={{ padding: 20, gap: 16 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
      >
        <Card>
          <Text style={s.label}>Balance</Text>
          <Text style={s.balance}>{formatCents(wallet?.balanceCents ?? 0)}</Text>
          {viewOnly && (
            <Text style={s.hint}>
              {wallet?.kycStatus === 'NEEDS_REVIEW'
                ? 'Your identity verification is being reviewed.'
                : wallet?.kycStatus === 'REJECTED'
                  ? 'We couldn’t verify your identity. Contact support.'
                  : wallet?.tier === 'SUSPENDED'
                    ? 'Your account is frozen. Contact support.'
                    : 'Verify your identity to add, send and receive money. Tap Add Cash to start.'}
            </Text>
          )}
        </Card>
        <ErrorText>{error}</ErrorText>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Button title="Add Cash" onPress={onAddCash} loading={addingCash} />
          </View>
          <View style={{ flex: 1 }}>
            <Button title="Send" onPress={() => navigation.navigate('Send')} disabled={!wallet?.canMoveMoney} />
          </View>
          <View style={{ flex: 1 }}>
            <Button title="Cash Out" variant="secondary" onPress={() => navigation.navigate('BankTransfer', { mode: 'cashOut' })} disabled={!wallet?.canMoveMoney} />
          </View>
        </View>

        <Text style={s.section}>Activity</Text>
        {txs.length === 0 && <Text style={s.hint}>No activity yet.</Text>}
        {txs.map((t) => {
          const incoming = t.direction === 'IN' || t.type === 'CASH_IN';
          const who = t.counterparty?.handle ? `@${t.counterparty.handle}` : t.counterparty?.fullName;
          return (
            <View key={t.id} style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={s.rowTitle}>
                  {TX_LABEL[t.type]}
                  {who ? ` ${incoming ? 'from' : 'to'} ${who}` : ''}
                </Text>
                {!!t.note && <Text style={s.hint}>{t.note}</Text>}
                <Text style={s.hint}>
                  {new Date(t.createdAt).toLocaleString()} · {t.status === 'POSTED' ? 'Completed' : t.status.toLowerCase()}
                </Text>
              </View>
              <Text style={[s.amount, { color: incoming ? colors.success : colors.text }]}>
                {incoming ? '+' : '−'}
                {formatCents(t.amountCents)}
              </Text>
            </View>
          );
        })}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  label: { color: colors.muted, fontSize: 13, fontWeight: '600', textTransform: 'uppercase' },
  balance: { fontSize: 40, fontWeight: '700', color: colors.text },
  hint: { color: colors.muted, fontSize: 13 },
  section: { fontSize: 18, fontWeight: '700', color: colors.text, marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.card, padding: 14, borderRadius: 12, gap: 8 },
  rowTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  amount: { fontSize: 16, fontWeight: '700' },
});
