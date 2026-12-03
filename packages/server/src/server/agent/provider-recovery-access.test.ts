import { expect, test } from "vitest";
import { BUILTIN_PROVIDER_IDS } from "@openkals/protocol/provider-manifest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import type { FetchCatalogOptions } from "./agent-sdk-types.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";
import { buildProviderRegistry } from "./provider-registry.js";
import { planQuotaRecovery } from "./quota-recovery-policy.js";

const cwd = process.cwd();

function overrides() {
  return Object.fromEntries(
    BUILTIN_PROVIDER_IDS.map((provider) => [provider, { enabled: provider === "claude" }]),
  );
}

test("derived profiles retain the host's denied tools for permission admission", () => {
  const definitions = buildProviderRegistry(createTestLogger(), {
    providerOverrides: {
      claude: { disallowedTools: ["Bash(killall:*)"] },
      "work-claude": { extends: "claude", label: "Work", disallowedTools: ["Bash(pkill:*)"] },
    },
  });
  expect(definitions.claude.runtimeDisallowedTools).toEqual(["Bash(killall:*)"]);
  expect(definitions["work-claude"]?.runtimeDisallowedTools).toEqual([
    "Bash(killall:*)",
    "Bash(pkill:*)",
  ]);
});

test("recovery checks current workspace access while ordinary warm snapshot reads remain passive", async () => {
  const client = createTestAgentClients().claude!;
  const requests: FetchCatalogOptions[] = [];
  client.fetchCatalog = async (options) => {
    requests.push(options);
    return {
      models: [{ provider: "claude", id: "haiku", label: "Haiku" }],
      modes: [],
      authStatus: options.verifyAccess ? "authenticated" : "unknown",
    };
  };
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: overrides(),
    extraClients: { claude: client },
  });
  try {
    await manager.listProviders({ cwd: cwd, wait: true });
    await manager.listProviders({ cwd: cwd, wait: true });
    expect(requests).toEqual([{ scope: "workspace", cwd: cwd, force: false }]);
    expect(
      (await manager.listQuotaRecoveryProviders(cwd)).find((entry) => entry.provider === "claude")
        ?.authStatus,
    ).toBe("authenticated");
    expect(requests).toEqual([
      { scope: "workspace", cwd: cwd, force: false },
      { scope: "workspace", cwd: cwd, force: false, verifyAccess: true },
    ]);
    expect(
      (await manager.listProviders({ cwd: cwd, wait: true })).find(
        (entry) => entry.provider === "claude",
      )?.authStatus,
    ).toBe("unknown");
  } finally {
    await manager.shutdown();
    manager.destroy();
  }
});

test("a failed recovery probe does not reuse an earlier sign-in receipt", async () => {
  const client = createTestAgentClients().claude!;
  client.fetchCatalog = async (options) => {
    if (options.verifyAccess) throw new Error("Metadata unavailable");
    return {
      models: [{ provider: "claude", id: "haiku", label: "Haiku" }],
      modes: [],
      authStatus: "authenticated",
    };
  };
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: overrides(),
    extraClients: { claude: client },
  });
  try {
    await manager.listProviders({ cwd, wait: true });
    const providers = await manager.listQuotaRecoveryProviders(cwd);
    expect(providers.find((entry) => entry.provider === "claude")).toMatchObject({
      error: expect.stringContaining("Metadata unavailable"),
      authStatus: undefined,
      credentialedModelIds: [],
    });
    expect(
      planQuotaRecovery({
        current: { provider: "codex", model: "luna" },
        failure: { error: "Usage limit reached" },
        providers,
      }),
    ).toEqual({ kind: "blocked", reason: "no_available_model" });
  } finally {
    await manager.shutdown();
    manager.destroy();
  }
});

test("a cold recovery makes one scoped native probe instead of warming and probing twice", async () => {
  const client = createTestAgentClients().claude!;
  const requests: FetchCatalogOptions[] = [];
  client.fetchCatalog = async (options) => {
    requests.push(options);
    return {
      models: [{ provider: "claude", id: "haiku", label: "Haiku" }],
      modes: [],
      authStatus: "authenticated",
    };
  };
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: overrides(),
    extraClients: { claude: client },
  });
  try {
    expect(
      (await manager.listQuotaRecoveryProviders(cwd)).find((entry) => entry.provider === "claude")
        ?.status,
    ).toBe("ready");
    expect(requests).toEqual([{ scope: "workspace", cwd, force: false, verifyAccess: true }]);
  } finally {
    await manager.shutdown();
    manager.destroy();
  }
});

test("a cached catalog error does not exclude a backend whose sign-in is now available", async () => {
  const client = createTestAgentClients().claude!;
  client.fetchCatalog = async (options) => {
    if (!options.verifyAccess) throw new Error("Old sign-in failure");
    return {
      models: [{ provider: "claude", id: "haiku", label: "Haiku" }],
      modes: [],
      authStatus: "authenticated",
    };
  };
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: overrides(),
    extraClients: { claude: client },
  });
  try {
    expect(
      (await manager.listProviders({ cwd, wait: true })).find(
        (entry) => entry.provider === "claude",
      )?.status,
    ).toBe("error");
    const providers = await manager.listQuotaRecoveryProviders(cwd);
    expect(
      planQuotaRecovery({
        current: { provider: "codex", model: "luna" },
        failure: { error: "Usage limit reached" },
        providers,
      }),
    ).toEqual({ kind: "switch", binding: { provider: "claude", model: "haiku" } });
  } finally {
    await manager.shutdown();
    manager.destroy();
  }
});

test("static configured models retain their list while explicit recovery requests obtain native access evidence", async () => {
  const client = createTestAgentClients().claude!;
  const requests: FetchCatalogOptions[] = [];
  client.fetchCatalog = async (options) => {
    requests.push(options);
    return {
      models: [
        { provider: "claude", id: "haiku", label: "Native" },
        { provider: "claude", id: "other", label: "Other" },
      ],
      modes: [],
      credentialedModelIds: ["haiku"],
    };
  };
  const definition = buildProviderRegistry(createTestLogger(), {
    providerOverrides: {
      claude: {
        models: [
          { id: "haiku", label: "My cheap model" },
          { id: "unconfigured", label: "Not credentialed" },
        ],
      },
    },
  }).claude;
  const normal = await definition.fetchCatalog(
    { scope: "workspace", cwd: cwd, force: false },
    client,
  );
  expect(requests).toEqual([]);
  expect(normal.models.map((model) => model.id)).toEqual(["haiku", "unconfigured"]);
  const checked = await definition.fetchCatalog(
    { scope: "workspace", cwd: cwd, force: false, verifyAccess: true },
    client,
  );
  expect(checked.models.map((model) => model.id)).toEqual(["haiku", "unconfigured"]);
  expect(checked.credentialedModelIds).toEqual(["haiku"]);
  expect(requests).toHaveLength(1);
});
