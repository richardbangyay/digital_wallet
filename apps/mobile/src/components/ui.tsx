import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, type TextInputProps, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export const colors = {
  bg: '#F7F8FA',
  card: '#FFFFFF',
  text: '#0F172A',
  muted: '#64748B',
  primary: '#2F6BFF',
  danger: '#DC2626',
  success: '#059669',
  border: '#E2E8F0',
};

export function Screen({ children, scroll = true }: { children: React.ReactNode; scroll?: boolean }) {
  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      {scroll ? <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">{children}</ScrollView> : <View style={styles.content}>{children}</View>}
    </SafeAreaView>
  );
}

export function Title({ children }: { children: React.ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function Body({ children, muted }: { children: React.ReactNode; muted?: boolean }) {
  return <Text style={[styles.body, muted && { color: colors.muted }]}>{children}</Text>;
}

export function ErrorText({ children }: { children?: React.ReactNode }) {
  if (!children) return null;
  return <Text style={styles.error}>{children}</Text>;
}

export function Button({
  title,
  onPress,
  loading,
  disabled,
  variant = 'primary',
}: {
  title: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'danger';
}) {
  const bg = variant === 'primary' ? colors.primary : variant === 'danger' ? colors.danger : colors.card;
  const fg = variant === 'secondary' ? colors.text : '#fff';
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [styles.button, { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }, variant === 'secondary' && styles.secondary]}
    >
      {loading ? <ActivityIndicator color={fg} /> : <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label: string }) {
  const { label, ...rest } = props;
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput placeholderTextColor={colors.muted} style={styles.input} {...rest} />
    </View>
  );
}

export function Card({ children }: { children: React.ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 20, gap: 16 },
  title: { fontSize: 26, fontWeight: '700', color: colors.text },
  body: { fontSize: 16, color: colors.text, lineHeight: 22 },
  error: { color: colors.danger, fontSize: 14 },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted, textTransform: 'uppercase' },
  input: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 14, fontSize: 18, color: colors.text },
  button: { borderRadius: 12, paddingVertical: 15, alignItems: 'center', justifyContent: 'center' },
  secondary: { borderWidth: 1, borderColor: colors.border },
  buttonText: { fontSize: 16, fontWeight: '600' },
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 16, gap: 8, borderWidth: 1, borderColor: colors.border },
});

/** Human-readable messages for API error codes. */
export function errorMessage(err: unknown): string {
  const e = err as { code?: string; message?: string };
  const map: Record<string, string> = {
    OTP_INVALID: 'That code is incorrect.',
    OTP_LOCKED: 'Too many incorrect attempts. Request a new code.',
    OTP_EXPIRED: 'That code has expired. Request a new one.',
    OTP_RATE_LIMITED: 'Too many codes requested. Please wait a few minutes.',
    INSUFFICIENT_FUNDS: 'Your balance is too low for this payment.',
    VELOCITY_LIMIT_EXCEEDED: 'This would exceed your limit. See Fees & limits.',
    RECIPIENT_NOT_FOUND: 'No PulseWallet user matches that handle or phone number.',
    RECIPIENT_CANNOT_RECEIVE: 'This person can’t receive money yet.',
    KYC_REQUIRED: 'Verify your identity first (tap Add Cash).',
    ACCOUNT_SUSPENDED: 'Your account is frozen. Contact support.',
    BIOMETRICS_UNAVAILABLE: 'Set up Face ID / fingerprint in your device settings first.',
    BIOMETRIC_CANCELLED: 'Biometric check was cancelled.',
    BIOMETRIC_VERIFICATION_FAILED: 'We couldn’t verify this device. Sign in with your phone number again.',
  };
  return (e.code && map[e.code]) || (e.message && map[e.message]) || e.message || 'Something went wrong.';
}
