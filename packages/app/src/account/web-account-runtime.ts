import { isWeb } from "@/constants/platform";
import { getIsElectron } from "@/constants/platform";
import { appDistribution } from "@/constants/distribution";
import { createIdentityToolkit } from "./identity-toolkit";
import { openFactoryFirebasePublicConfiguration } from "./firebase-public-configuration";
import { createWebAccountService, type WebAccountService } from "./web-account";

let singleton: WebAccountService | null | undefined;

export function resolveWebAccountService(): WebAccountService | null {
  if (
    !appDistribution.officialAccount ||
    !isWeb ||
    getIsElectron() ||
    typeof window === "undefined"
  ) {
    return null;
  }
  if (singleton !== undefined) return singleton;
  singleton = createWebAccountService({
    toolkit: createIdentityToolkit({
      apiKey: openFactoryFirebasePublicConfiguration.apiKey,
    }),
    tokens: window.localStorage,
    ephemeral: window.sessionStorage,
    assign: {
      assign(url) {
        window.location.assign(url);
      },
    },
  });
  return singleton;
}

export function webContinueUri(): string {
  return `${window.location.origin}/`;
}
