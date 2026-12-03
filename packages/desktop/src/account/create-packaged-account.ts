import type { AccountOwnerIdentity, FirebaseAccountService } from "./firebase-account-service.js";
import { createUnavailableAccountService } from "./unavailable-account-service.js";

let singleton: FirebaseAccountService | null = null;

/** Account integration is disabled; retain the subscription contract for existing callers. */
export function onPackagedAccountSessionChanged(
  _listener: (owner: AccountOwnerIdentity | null) => void,
): () => void {
  return () => {};
}

export function resolvePackagedAccountService(): FirebaseAccountService {
  singleton ??= createUnavailableAccountService();
  return singleton;
}

export function resetPackagedAccountServiceForTests(): void {
  singleton = null;
}
