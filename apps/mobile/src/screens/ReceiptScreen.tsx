import React from 'react';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { formatCents } from '../lib/money';
import { Body, Button, Screen, Title } from '../components/ui';
import type { AppStackParams } from '../navigation';

export function ReceiptScreen({ route, navigation }: NativeStackScreenProps<AppStackParams, 'Receipt'>) {
  const { title, amountCents, detail } = route.params;
  return (
    <Screen>
      <Title>{title}</Title>
      <Title>{formatCents(amountCents)}</Title>
      {!!detail && <Body muted>{detail}</Body>}
      <Button title="Done" onPress={() => navigation.popToTop()} />
    </Screen>
  );
}
