import { afterEach, describe, expect, it, vi } from "vitest";

async function loadRuntime(officialAccount: boolean) {
  vi.resetModules();
  const toolkit = { kind: "toolkit" };
  const service = { kind: "service" };
  const createIdentityToolkit = vi.fn(() => toolkit);
  const createWebAccountService = vi.fn(() => service);

  vi.doMock("@/constants/platform", () => ({
    isWeb: true,
    getIsElectron: () => false,
  }));
  vi.doMock("@/constants/distribution", () => ({
    appDistribution: { officialAccount },
  }));
  vi.doMock("./identity-toolkit", () => ({ createIdentityToolkit }));
  vi.doMock("./web-account", () => ({ createWebAccountService }));
  vi.doMock("./firebase-public-configuration", () => ({
    openFactoryFirebasePublicConfiguration: { apiKey: "official-api-key" },
  }));
  vi.stubGlobal("window", {
    localStorage: { kind: "local" },
    sessionStorage: { kind: "session" },
    location: {
      origin: "https://self-hosted.example",
      assign: vi.fn(),
    },
  });

  const runtime = await import("./web-account-runtime");
  return { runtime, createIdentityToolkit, createWebAccountService, service };
}

describe("web account distribution boundary", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("returns before constructing official Firebase account services for self-hosted builds", async () => {
    const { runtime, createIdentityToolkit, createWebAccountService } = await loadRuntime(false);

    expect(runtime.resolveWebAccountService()).toBeNull();
    expect(createIdentityToolkit).not.toHaveBeenCalled();
    expect(createWebAccountService).not.toHaveBeenCalled();
  });

  it("constructs and caches the account service for official web builds", async () => {
    const { runtime, createIdentityToolkit, createWebAccountService, service } =
      await loadRuntime(true);

    expect(runtime.resolveWebAccountService()).toBe(service);
    expect(runtime.resolveWebAccountService()).toBe(service);
    expect(createIdentityToolkit).toHaveBeenCalledTimes(1);
    expect(createWebAccountService).toHaveBeenCalledTimes(1);
  });
});
