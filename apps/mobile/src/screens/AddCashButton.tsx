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
  const { data } = await api.post<{ flow: 'KYC_REQUIRED' | 'FUND_WALLET'; link_token: string }>('/wallet/cash-in/link-token');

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
      const session =
        data.flow === 'KYC_REQUIRED'
          ? await createPlaidIdentityVerificationSession({ token: data.link_token, onSuccess, onExit, onEvent })
          : await createPlaidLinkSession({ token: data.link_token, onSuccess, onExit, onEvent });
      await session.open();
    };
    start().catch(reject);
  });
}
