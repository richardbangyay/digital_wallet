import React from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useSession } from './providers/SessionProvider';
import { InactivityProvider } from './providers/InactivityProvider';
import { PhoneEntryScreen } from './screens/PhoneEntryScreen';
import { OtpVerifyScreen } from './screens/OtpVerifyScreen';
import { BiometricEnrollScreen } from './screens/BiometricEnrollScreen';
import { LockScreen } from './screens/LockScreen';
import { WalletScreen } from './screens/WalletScreen';
import { SendScreen } from './screens/SendScreen';
import { BankTransferScreen } from './screens/BankTransferScreen';
import { ReceiptScreen } from './screens/ReceiptScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { colors } from './components/ui';

export type AuthStackParams = {
  PhoneEntry: undefined;
  OtpVerify: { phoneE164: string };
};

export type AppStackParams = {
  Wallet: undefined;
  Send: undefined;
  BankTransfer: { mode: 'cashIn' | 'cashOut' };
  Receipt: { title: string; amountCents: number; detail?: string };
  Profile: undefined;
};

const AuthStack = createNativeStackNavigator<AuthStackParams>();
const AppStack = createNativeStackNavigator<AppStackParams>();

function AppScreens() {
  return (
    <AppStack.Navigator>
      <AppStack.Screen
        name="Wallet"
        component={WalletScreen}
        options={({ navigation }) => ({
          title: 'PulseWallet',
          headerRight: () => (
            <Pressable onPress={() => navigation.navigate('Profile')} accessibilityRole="button">
              <Text style={{ color: colors.primary, fontSize: 16 }}>Profile</Text>
            </Pressable>
          ),
        })}
      />
      <AppStack.Screen name="Send" component={SendScreen} options={{ title: 'Send' }} />
      <AppStack.Screen name="BankTransfer" component={BankTransferScreen} options={{ title: 'Bank transfer' }} />
      <AppStack.Screen name="Receipt" component={ReceiptScreen} options={{ headerShown: false, gestureEnabled: false }} />
      <AppStack.Screen name="Profile" component={ProfileScreen} />
    </AppStack.Navigator>
  );
}

/** Routes on the session state machine; the wallet is only mounted while a live server session exists. */
export function RootNavigator() {
  const session = useSession();
  switch (session.status) {
    case 'loading':
      return (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator />
        </View>
      );
    case 'signedOut':
      return (
        <AuthStack.Navigator screenOptions={{ headerShadowVisible: false, title: '' }}>
          <AuthStack.Screen name="PhoneEntry" component={PhoneEntryScreen} />
          <AuthStack.Screen name="OtpVerify" component={OtpVerifyScreen} />
        </AuthStack.Navigator>
      );
    case 'enrolling':
      return <BiometricEnrollScreen />;
    case 'locked':
      return <LockScreen />;
    case 'active':
      return (
        <InactivityProvider onSessionExpired={session.lock}>
          <AppScreens />
        </InactivityProvider>
      );
  }
}
