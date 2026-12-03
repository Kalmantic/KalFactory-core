import { afterEach, expect, test, vi } from "vitest";
import {
  resetPackagedAccountServiceForTests,
  resolvePackagedAccountService,
} from "./create-packaged-account.js";

afterEach(() => {
  resetPackagedAccountServiceForTests();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("desktop builds never restore Firebase credentials or launch Firebase login", async () => {
  const network = vi.fn(() => {
    throw new Error("Unexpected account network request");
  });
  vi.stubGlobal("fetch", network);
  vi.stubEnv("OPENKALS_DISTRIBUTION", "official");
  const accounts = resolvePackagedAccountService();
  await expect(accounts.snapshot()).resolves.toEqual({ signedIn: false });
  await expect(accounts.signInGoogle()).rejects.toMatchObject({ code: "unavailable" });
  await expect(accounts.updateAuthorization()).resolves.toBeNull();
  expect(accounts.uid()).toBeNull();
  expect(network).not.toHaveBeenCalled();
});
