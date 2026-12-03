import { expect, test } from "@playwright/test";
import {
  FACTORY_PLUGIN_ID,
  type FactoryPluginClient,
  type FactorySettingsResult,
} from "../support/helpers/factory-local";
import {
  pinTc128CodexOpenCodeSlots,
  readTc128PlannerBinding,
  requireTc128PlannerBinding,
} from "./factory-tc128-provider-policy";

const plannerBinding = "opencode/opencode-go/gpt-6-luna";
const codexBinding = "codex/gpt-6-luna";

class Tc128SettingsClient implements FactoryPluginClient {
  readonly calls: Array<{ name: string; input: Record<string, unknown> }> = [];
  private getIndex = 0;

  constructor(
    private readonly catalogs: string[][],
    private readonly getError?: Error,
  ) {}

  async invokePluginRpc(
    pluginId: string,
    name: string,
    input: Record<string, unknown>,
  ): Promise<unknown> {
    expect(pluginId).toBe(FACTORY_PLUGIN_ID);
    this.calls.push({ name, input });
    if (name === "factory.settings.get") {
      if (this.getError) throw this.getError;
      const catalog = this.catalogs[Math.min(this.getIndex, this.catalogs.length - 1)] ?? [];
      this.getIndex += 1;
      return settingsResult(catalog);
    }
    if (name === "factory.settings.set") {
      return settingsResult(this.catalogs.at(-1) ?? []);
    }
    throw new Error(`Unexpected RPC ${name}`);
  }
}

function settingsResult(providers: string[]): FactorySettingsResult {
  return {
    ok: true,
    message: null,
    liveProviders: providers.map((provider) => ({ provider })),
  };
}

test("pre-plan selection reads the public catalog without mutating settings", async () => {
  const client = new Tc128SettingsClient([["opencode/opencode/gpt-5.6-luna", plannerBinding]]);

  await expect(readTc128PlannerBinding(client, {})).resolves.toBe(plannerBinding);
  expect(client.calls).toEqual([{ name: "factory.settings.get", input: {} }]);
});

test("an exact OpenCode Go environment override selects that live planner", async () => {
  const overridden = "opencode/opencode-go/gpt-6-astra";
  const client = new Tc128SettingsClient([[plannerBinding, overridden]]);

  await expect(
    readTc128PlannerBinding(client, { E2E_FACTORY_MAKER_PROVIDER: overridden }),
  ).resolves.toBe(overridden);
  expect(client.calls).toEqual([{ name: "factory.settings.get", input: {} }]);
});

for (const overrideCase of [
  {
    name: "invalid namespace",
    value: "opencode/opencode/gpt-6-luna",
    catalog: [plannerBinding],
    error: /must be an exact opencode\/opencode-go\/\* binding/i,
  },
  {
    name: "unlisted Go binding",
    value: "opencode/opencode-go/gpt-not-live",
    catalog: [plannerBinding],
    error: /absent from the live Factory catalog/i,
  },
] as const) {
  test(`${overrideCase.name} override fails without changing settings`, async () => {
    const client = new Tc128SettingsClient([[...overrideCase.catalog]]);

    await expect(
      readTc128PlannerBinding(client, {
        E2E_FACTORY_MAKER_PROVIDER: overrideCase.value,
      }),
    ).rejects.toThrow(overrideCase.error);
    expect(client.calls).toEqual([{ name: "factory.settings.get", input: {} }]);
  });
}

test("a blank override falls back to the deterministic live Go planner without mutation", async () => {
  const client = new Tc128SettingsClient([[plannerBinding]]);

  await expect(
    readTc128PlannerBinding(client, { E2E_FACTORY_MAKER_PROVIDER: " \t\n" }),
  ).resolves.toBe(plannerBinding);
  expect(client.calls).toEqual([{ name: "factory.settings.get", input: {} }]);
});

test("successful planner evidence reconstructs and reuses the exact selected Go binding", () => {
  expect(
    requireTc128PlannerBinding(
      { provider: "opencode", model: "opencode-go/gpt-6-luna" },
      plannerBinding,
    ),
  ).toBe(plannerBinding);
});

for (const evidenceCase of [
  {
    name: "full provider string with contradictory model",
    evidence: { provider: plannerBinding, model: "opencode-go/gpt-6-astra" },
    error: /provider must be exactly opencode/i,
  },
  {
    name: "missing provider",
    evidence: { provider: " ", model: "opencode-go/gpt-6-luna" },
    error: /provider must be exactly opencode/i,
  },
  {
    name: "wrong provider",
    evidence: { provider: "codex", model: "opencode-go/gpt-6-luna" },
    error: /provider must be exactly opencode/i,
  },
  {
    name: "missing model",
    evidence: { provider: "opencode", model: " " },
    error: /model must be an exact nonblank opencode-go/i,
  },
  {
    name: "wrong model namespace",
    evidence: { provider: "opencode", model: "opencode/gpt-6-luna" },
    error: /model must be an exact nonblank opencode-go/i,
  },
  {
    name: "different selected model",
    evidence: { provider: "opencode", model: "opencode-go/gpt-6-astra" },
    error: /does not match selected/i,
  },
] as const) {
  test(`${evidenceCase.name} planner evidence fails closed`, () => {
    expect(() => requireTc128PlannerBinding(evidenceCase.evidence, plannerBinding)).toThrow(
      evidenceCase.error,
    );
  });
}

test("missing successful planner Checker fails without changing settings", async () => {
  const client = new Tc128SettingsClient([[codexBinding]]);

  await expect(
    pinTc128CodexOpenCodeSlots(client, plannerBinding, {
      enableCodex: async () => {},
    }),
  ).rejects.toThrow(/no longer present in the live Factory catalog/i);
  expect(client.calls.filter((call) => call.name === "factory.settings.set")).toEqual([]);
});

test("only missing Codex warm-up is retried before the exact slot is set", async () => {
  const client = new Tc128SettingsClient([[plannerBinding], [plannerBinding, codexBinding]]);
  let now = 0;
  const waits: number[] = [];

  await expect(
    pinTc128CodexOpenCodeSlots(client, plannerBinding, {
      enableCodex: async () => {},
      timeoutMs: 10,
      pollIntervalMs: 1,
      now: () => now,
      wait: async (delayMs) => {
        waits.push(delayMs);
        now += delayMs;
      },
    }),
  ).resolves.toEqual({ codex: codexBinding, checker: plannerBinding });
  expect(waits).toEqual([1]);
  expect(client.calls.at(-1)).toEqual({
    name: "factory.settings.set",
    input: {
      maxParallelInstances: 1,
      slots: [{ makerProvider: codexBinding, checkerProvider: plannerBinding }],
    },
  });
});

test("public settings failures are not retried as Codex warm-up", async () => {
  const client = new Tc128SettingsClient([[plannerBinding]], new Error("settings unavailable"));
  let waits = 0;

  await expect(
    pinTc128CodexOpenCodeSlots(client, plannerBinding, {
      enableCodex: async () => {},
      wait: async () => {
        waits += 1;
      },
    }),
  ).rejects.toThrow("settings unavailable");
  expect(waits).toBe(0);
  expect(client.calls).toEqual([{ name: "factory.settings.get", input: {} }]);
});

test("missing Codex exhausts the bounded retry budget without changing settings", async () => {
  const client = new Tc128SettingsClient([[plannerBinding]]);
  let now = 0;

  await expect(
    pinTc128CodexOpenCodeSlots(client, plannerBinding, {
      enableCodex: async () => {},
      timeoutMs: 3,
      pollIntervalMs: 1,
      now: () => now,
      wait: async (delayMs) => {
        now += delayMs;
      },
    }),
  ).rejects.toThrow(/did not become ready after 3 public catalog checks/i);
  expect(client.calls).toHaveLength(3);
  expect(client.calls.every((call) => call.name === "factory.settings.get")).toBe(true);
});
