import { app, shell } from "electron";
import { createSafeStorageCredentialStore } from "./credential-store.js";
import {
  createFirebaseAccountService,
  type AccountOwnerIdentity,
  type FirebaseAccountService,
} from "./firebase-account-service.js";
import { createFirebaseAuthSdk } from "./firebase-auth-sdk.js";
import { claimOpenFactoryOsProtocol } from "./claim-openfactory-os-protocol.js";
import { createBrowserSignInCapture } from "./google-sign-in-browser.js";
import { waitForGoogleAuthReturn } from "./google-sign-in-return.js";
import { getDesktopDistribution } from "../distribution.js";
import { createUnavailableAccountService } from "./unavailable-account-service.js";

let singleton: FirebaseAccountService | null = null;
const sessionListeners = new Set<(owner: AccountOwnerIdentity | null) => void>();

/** Account transitions of the packaged account service; see `onSessionChanged`. */
export function onPackagedAccountSessionChanged(
  listener: (owner: AccountOwnerIdentity | null) => void,
): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function resolvePackagedAccountService(): FirebaseAccountService {
  if (singleton) return singleton;
  if (!getDesktopDistribution().officialAccount) {
    singleton = createUnavailableAccountService();
    return singleton;
  }
  const userDataPath = app.getPath("userData");
  singleton = createFirebaseAccountService({
    store: createSafeStorageCredentialStore(userDataPath),
    sessionIdStore: createSafeStorageCredentialStore(userDataPath, "google-auth-session.bin"),
    auth: createFirebaseAuthSdk(),
    captureGoogleRedirect: createBrowserSignInCapture({
      openExternal: (url) => shell.openExternal(url),
      waitForReturn: waitForGoogleAuthReturn,
      claimProtocol: claimOpenFactoryOsProtocol,
    }),
    onSessionChanged: (owner) => {
      for (const listener of sessionListeners) listener(owner);
    },
  });
  return singleton;
}

export function resetPackagedAccountServiceForTests(): void {
  singleton = null;
}
