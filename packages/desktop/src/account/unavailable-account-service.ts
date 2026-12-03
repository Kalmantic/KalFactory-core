import { AccountServiceError, type AccountSnapshot } from "./account-session.js";
import type { FirebaseAccountService } from "./firebase-account-service.js";

export const SELF_HOSTED_ACCOUNT_UNAVAILABLE_MESSAGE =
  "Accounts are unavailable in self-hosted builds.";

export function createUnavailableAccountService(): FirebaseAccountService {
  const signedOut: AccountSnapshot = { signedIn: false };
  const unavailable = (): never => {
    throw new AccountServiceError("unavailable", SELF_HOSTED_ACCOUNT_UNAVAILABLE_MESSAGE);
  };

  return {
    snapshot: async () => signedOut,
    signInEmail: async () => unavailable(),
    signUpEmail: async () => unavailable(),
    signInGoogle: async () => unavailable(),
    signInMicrosoft: async () => unavailable(),
    completeAuthReturn: async () => unavailable(),
    signOut: async () => signedOut,
    uid: () => null,
    updateAuthorization: async () => null,
    updateAuthorizationLease: async () => null,
  };
}
