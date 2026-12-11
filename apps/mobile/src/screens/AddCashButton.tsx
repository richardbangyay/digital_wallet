import { Alert } from 'react-native';
import { createPlaidIdentityVerificationSession, createPlaidLinkSession, type LinkExit, type LinkSuccess } from 'react-native-plaid-link-sdk';
import { api } from '../services/api';

export type AddCashOutcome = 'KYC_SUBMITTED' | 'BANK_LINKED' | 'CANCELLED';

/**
 * Spec §4C: the "Add Cash" trigger. The backend decides which Plaid flow to open:
 *  - KYC_REQUIRED: Plaid Identity Verification (ID + selfie). On success we ask the backend to sync the
 *    result (the IDENTITY_VERIFICATION webhook is the source of truth; sync covers a delayed webhook).
 *  - FUND_WALLET: Plaid Link (auth + transfer) to connect a checking account; the public_token is exchanged
 *    server-side for an access token that is stored envelope-encrypted.
 *
 * Uses react-native-plaid-link-sdk v13 session APIs (create session -> open).
 */
export async function handleAddCashPress(): Promise<{ outcome: AddCashOutcome; flow: 'KYC_REQUIRED' | 'FUND_WALLET' }> {
  const { data } = await api.post<{ flow: 'KYC_REQUIRED' | 'FUND_WALLET'; link_token: string; mock?: boolean }>('/wallet/cash-in/link-token');

  return new Promise((resolve, reject) => {
    const onSuccess = async (success: LinkSuccess) => {
      try {
        if (data.flow === 'KYC_REQUIRED') {
          await api.post('/wallet/kyc/sync');
          resolve({ outcome: 'KYC_SUBMITTED', flow: data.flow });
        } else {
          await api.post('/wallet/plaid/exchange-token', {
            publicToken: success.publicToken,
            accountId: success.metadata.accounts[0]?.id,
            institutionName: success.metadata.institution?.name ?? null,
          });
          resolve({ outcome: 'BANK_LINKED', flow: data.flow });
        }
      } catch (err) {
        reject(err);
      }
    };
    const onExit = (exit: LinkExit) => {
      if (exit.error) console.warn('Plaid flow exited with error:', exit.error.displayMessage);
      resolve({ outcome: 'CANCELLED', flow: data.flow });
    };
    const onEvent = () => undefined;

    const start = async () => {
      if (data.mock) {
        // Local development: the API runs a mock Plaid (PLAID_MODE=mock) and its token is not a real Plaid
        // token, so real Plaid Link would fail ("Internal error occurred"). Stand in for the Plaid screens.
        const ok = await confirmMockPlaid(data.flow);
        if (!ok) return onExit({} as LinkExit);
        return onSuccess({
          publicToken: `public-sandbox-mock-${Date.now()}`,
          metadata: { accounts: [{ id: 'acct_mock_checking_0000' }], institution: { name: 'First Platypus Bank' } },
        } as unknown as LinkSuccess);
      }
      const session =
        data.flow === 'KYC_REQUIRED'
          ? await createPlaidIdentityVerificationSession({ token: data.link_token, onSuccess, onExit, onEvent })
          : await createPlaidLinkSession({ token: data.link_token, onSuccess, onExit, onEvent });
      await session.open();
    };
    start().catch(reject);
  });
}

/** Local-dev stand-in for the Plaid screens, shown only when the API reports a mock Plaid. */
function confirmMockPlaid(flow: 'KYC_REQUIRED' | 'FUND_WALLET'): Promise<boolean> {
  const [title, message, action] =
    flow === 'KYC_REQUIRED'
      ? ['Identity check (test mode)', 'The server is using pretend Plaid, so no ID scan is needed. Continue to pass the identity check?', 'Pass check']
      : ['Link a bank (test mode)', 'The server is using pretend Plaid. Continue to link the test checking account at First Platypus Bank?', 'Link bank'];
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: action, onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );
}
