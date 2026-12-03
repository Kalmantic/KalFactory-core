import { describe, expect, it } from "vitest";
import { AccountServiceError } from "./account-session.js";
import {
  createUnavailableAccountService,
  SELF_HOSTED_ACCOUNT_UNAVAILABLE_MESSAGE,
} from "./unavailable-account-service.js";

describe("self-hosted account boundary", () => {
  it("stays signed out and never exposes update authorization", async () => {
    const accounts = createUnavailableAccountService();

    await expect(accounts.snapshot()).resolves.toEqual({ signedIn: false });
    await expect(accounts.signOut()).resolves.toEqual({ signedIn: false });
    await expect(accounts.updateAuthorization()).resolves.toBeNull();
    await expect(accounts.updateAuthorizationLease()).resolves.toBeNull();
    expect(accounts.uid()).toBeNull();
  });

  it("rejects every official sign-in entry point with a typed local error", async () => {
    const accounts = createUnavailableAccountService();
    const operations = [
      accounts.signInEmail("person@example.test", "password"),
      accounts.signUpEmail("person@example.test", "password"),
      accounts.signInGoogle(),
      accounts.signInMicrosoft(),
      accounts.completeAuthReturn(new URL("openfactory://auth/google?code=unused")),
    ];

    for (const operation of operations) {
      await expect(operation).rejects.toMatchObject({
        name: "AccountServiceError",
        code: "unavailable",
        message: SELF_HOSTED_ACCOUNT_UNAVAILABLE_MESSAGE,
      } satisfies Partial<AccountServiceError>);
    }
  });
});
