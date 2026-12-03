import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import { buildProviderRegistry } from "../../provider-registry.js";
import { PiRpcAgentClient } from "./agent.js";

afterEach(() => vi.restoreAllMocks());

test.each(["models", "additionalModels"] as const)(
  "Pi %s retains the native backend identity and curated model choices",
  async (kind) => {
    const discovery = vi
      .spyOn(PiRpcAgentClient.prototype, "fetchCatalog")
      .mockResolvedValue({ models: [], modes: [] });
    const logger = pino({ level: "silent" });
    const registry = buildProviderRegistry(logger, {
      providerOverrides: {
        pi: {
          [kind]: [
            { id: "minimax/MiniMax-M3", label: "My fast model", isDefault: true },
            { id: "openrouter/team/model", label: "My routed model" },
          ],
        },
      },
    });
    const catalog = await registry.pi.fetchCatalog({ scope: "global", force: false });
    expect(catalog.models).toMatchObject([
      {
        provider: "pi",
        id: "minimax/MiniMax-M3",
        label: "My fast model",
        isDefault: true,
        metadata: { provider: "minimax", modelId: "MiniMax-M3", factoryManagedGoalContext: true },
      },
      {
        id: "openrouter/team/model",
        metadata: {
          provider: "openrouter",
          modelId: "team/model",
          factoryManagedGoalContext: true,
        },
      },
    ]);
    expect(discovery).toHaveBeenCalledTimes(1);
  },
);

test.each(["haiku", "minimax:MiniMax-M3", "/MiniMax-M3", "minimax/"])(
  "an unqualified or noncanonical Pi selection %s keeps its literal id without gaining backend metadata",
  (id) => {
    const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }) });
    const model = { provider: "pi", id, label: "My selection" };
    expect(client.resolveConfiguredModel?.(model) ?? model).toEqual(model);
  },
);

test("a derived Pi profile keeps its profile id and the native model vendor", async () => {
  vi.spyOn(PiRpcAgentClient.prototype, "fetchCatalog").mockResolvedValue({ models: [], modes: [] });
  const registry = buildProviderRegistry(pino({ level: "silent" }), {
    providerOverrides: {
      "work-pi": {
        extends: "pi",
        label: "Work",
        models: [{ id: "minimax/MiniMax-M3", label: "Fast" }],
      },
    },
  });
  expect(
    (await registry["work-pi"]!.fetchCatalog({ scope: "global", force: false })).models,
  ).toMatchObject([
    {
      provider: "work-pi",
      id: "minimax/MiniMax-M3",
      metadata: { provider: "minimax", modelId: "MiniMax-M3", factoryManagedGoalContext: true },
    },
  ]);
});

test("Pi owns a configured model's routing metadata while preserving its display and thinking choices", () => {
  const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }) });
  expect(
    client.resolveConfiguredModel?.({
      provider: "my-pi",
      id: "minimax/MiniMax-M3",
      label: "My model",
      thinkingOptions: [{ id: "off", label: "Off" }],
      defaultThinkingOptionId: "off",
      metadata: { provider: "openai", modelId: "different-model", customNote: "Keep this" },
    }),
  ).toMatchObject({
    provider: "my-pi",
    id: "minimax/MiniMax-M3",
    label: "My model",
    thinkingOptions: [{ id: "off", label: "Off" }],
    defaultThinkingOptionId: "off",
    metadata: {
      provider: "minimax",
      modelId: "MiniMax-M3",
      factoryManagedGoalContext: true,
      customNote: "Keep this",
    },
  });
});
