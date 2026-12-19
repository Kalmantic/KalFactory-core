import { describe, expect, it } from "vitest";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "@openkals/protocol/agent-types";
import {
  isNewChatCatalogLoading,
  resolveExplicitNewChatModel,
  resolveNewChatModel,
} from "./new-chat-model";

const entries: ProviderSnapshotEntry[] = [
  {
    provider: "opencode",
    enabled: true,
    status: "ready",
    models: [
      {
        provider: "opencode",
        id: "large",
        aliases: ["old"],
        label: "Large",
        metadata: { cost: { input: 1, output: 8 } },
      },
      {
        provider: "opencode",
        id: "small",
        label: "Small",
        metadata: { cost: { input: 2, output: 1 } },
      },
    ],
  },
  {
    provider: "b",
    enabled: true,
    status: "ready",
    models: [
      { provider: "b", id: "unknown", label: "Unknown" },
      {
        provider: "b",
        id: "hidden",
        label: "Hidden",
        isSelectable: false,
        metadata: { cost: { input: 0, output: 0 } },
      },
    ],
  },
  {
    provider: "c",
    enabled: true,
    status: "loading",
    models: [
      {
        provider: "c",
        id: "loading",
        label: "Loading",
        metadata: { cost: { input: 0, output: 0 } },
      },
    ],
  },
];

const piPricing = {
  currency: "USD",
  unit: "per-million-tokens",
  source: "provider-catalog",
  input: 0.1,
  output: 0.4,
};
function piEntry(models: AgentModelDefinition[]): ProviderSnapshotEntry {
  return { provider: "pi", enabled: true, status: "ready", models };
}
function piModel(id: string, tokenPricing: unknown = piPricing): AgentModelDefinition {
  return { provider: "pi", id, label: id, metadata: { tokenPricing } };
}

describe("new chat model selection", () => {
  it("uses normalized Pi prices for an unavailable explicit default without changing it", () => {
    const explicitDefault = Object.freeze({ providerId: "codex", modelId: "missing" });
    expect(
      resolveNewChatModel({
        entries: [...entries, piEntry([piModel("openai/small")])],
        explicitDefault,
      }),
    ).toEqual({ providerId: "pi", modelId: "openai/small" });
    expect(explicitDefault).toEqual({ providerId: "codex", modelId: "missing" });
    expect(
      resolveNewChatModel({
        entries: [...entries, piEntry([piModel("openai/small")])],
        explicitDefault: { providerId: "opencode", modelId: "large" },
      }),
    ).toEqual({ providerId: "opencode", modelId: "large" });
  });
  it("breaks equal normalized Pi prices by model id regardless of catalog order", () => {
    const models = [piModel("openai/z"), piModel("openai/a")];
    for (const ordered of [models, models.toReversed()]) {
      expect(resolveNewChatModel({ entries: [piEntry(ordered)], explicitDefault: null })).toEqual({
        providerId: "pi",
        modelId: "openai/a",
      });
    }
  });
  it.each([
    { ...piPricing, input: 0 },
    { ...piPricing, output: 0 },
    { ...piPricing, input: -1 },
    { ...piPricing, input: "1" },
    { ...piPricing, output: Number.NaN },
    { ...piPricing, input: Number.POSITIVE_INFINITY },
    { ...piPricing, input: Number.MAX_VALUE },
    { ...piPricing, currency: "EUR" },
    { ...piPricing, unit: "per-token" },
    { ...piPricing, source: "guess" },
    { ...piPricing, tiers: [] },
    { input: 1, output: 1 },
    null,
  ])("does not compare malformed or ambiguous Pi pricing: %j", (pricing) => {
    expect(
      resolveNewChatModel({
        entries: [piEntry([piModel("unknown", pricing), piModel("priced")])],
        explicitDefault: null,
      }),
    ).toEqual({ providerId: "pi", modelId: "priced" });
  });
  it("requires the verified Pi provider identity on both entry and model", () => {
    const forged = { ...piModel("forged"), provider: "other" };
    const cases = [[piEntry([forged])], [{ ...piEntry([piModel("forged")]), provider: "other" }]];
    for (const catalog of cases)
      expect(resolveNewChatModel({ entries: catalog, explicitDefault: null })).toBeNull();
    expect(
      resolveNewChatModel({
        entries: [
          piEntry([
            {
              provider: "pi",
              id: "raw",
              label: "Raw",
              metadata: { cost: { input: 0, output: 0 } },
            },
            piModel("priced"),
          ]),
        ],
        explicitDefault: null,
      }),
    ).toEqual({ providerId: "pi", modelId: "priced" });
  });
  it("waits for enabled loading providers before choosing a fallback", () => {
    expect(isNewChatCatalogLoading(entries)).toBe(true);
    expect(isNewChatCatalogLoading(entries.map((entry) => ({ ...entry, enabled: false })))).toBe(
      false,
    );
    expect(isNewChatCatalogLoading([])).toBe(false);
  });
  it("uses the available explicit default, including an alias", () => {
    expect(
      resolveNewChatModel({ entries, explicitDefault: { providerId: "opencode", modelId: "old" } }),
    ).toEqual({ providerId: "opencode", modelId: "large" });
  });
  it("resolves a configured default while an unrelated provider is loading", () => {
    expect(
      resolveExplicitNewChatModel(entries, { providerId: "opencode", modelId: "old" }),
    ).toEqual({
      providerId: "opencode",
      modelId: "large",
    });
  });
  it("does not resolve missing, logged-out, disabled or unselectable explicit defaults", () => {
    const explicitDefault = { providerId: "opencode", modelId: "large" };
    const entry = entries[0]!;
    for (const unavailable of [
      { ...entry, authStatus: "unauthenticated" as const },
      { ...entry, status: "loading" as const },
      { ...entry, enabled: false },
      { ...entry, models: entry.models?.map((model) => ({ ...model, isSelectable: false })) },
      { ...entry, models: entry.models?.map((model) => ({ ...model, provider: "foreign" })) },
    ]) {
      expect(resolveExplicitNewChatModel([unavailable], explicitDefault)).toBeNull();
    }
    expect(resolveExplicitNewChatModel(undefined, explicitDefault)).toBeNull();
    expect(resolveExplicitNewChatModel([entry], null)).toBeNull();
    expect(resolveExplicitNewChatModel([entry], { ...explicitDefault, modelId: " " })).toBeNull();
  });
  it("uses the lowest estimated 3:1 cost when the default is unavailable", () => {
    expect(
      resolveNewChatModel({ entries, explicitDefault: { providerId: "missing", modelId: "old" } }),
    ).toEqual({ providerId: "opencode", modelId: "small" });
  });
  it("does not compare untyped cost metadata from other providers", () => {
    const catalog: ProviderSnapshotEntry[] = [
      {
        provider: "other",
        enabled: true,
        status: "ready",
        models: [
          {
            provider: "other",
            id: "fake",
            label: "Fake",
            metadata: { cost: { input: 0, output: 0 } },
          },
        ],
      },
      {
        provider: "opencode",
        enabled: true,
        status: "ready",
        models: [
          {
            provider: "opencode",
            id: "priced",
            label: "Priced",
            metadata: { cost: { input: 1, output: 1 } },
          },
        ],
      },
    ];
    expect(resolveNewChatModel({ entries: catalog, explicitDefault: null })).toEqual({
      providerId: "opencode",
      modelId: "priced",
    });
  });
  it("counts free models and breaks ties deterministically", () => {
    const free: ProviderSnapshotEntry[] = [
      {
        provider: "opencode",
        enabled: true,
        status: "ready",
        models: [
          {
            provider: "opencode",
            id: "z",
            label: "Z",
            metadata: { cost: { input: 0, output: 0 } },
          },
          {
            provider: "opencode",
            id: "a",
            label: "A",
            metadata: { cost: { input: 0, output: 0 } },
          },
        ],
      },
    ];
    expect(resolveNewChatModel({ entries: free, explicitDefault: null })).toEqual({
      providerId: "opencode",
      modelId: "a",
    });
  });
  it("uses the advertised default when every price is unknown", () => {
    const unknown: ProviderSnapshotEntry[] = [
      {
        provider: "x",
        enabled: true,
        status: "ready",
        models: [
          { provider: "x", id: "a", label: "A", metadata: { cost: { input: -1, output: 0 } } },
          { provider: "x", id: "z", label: "Z", isDefault: true },
        ],
      },
    ];
    expect(resolveNewChatModel({ entries: unknown, explicitDefault: null })).toEqual({
      providerId: "x",
      modelId: "z",
    });
    expect(resolveNewChatModel({ entries: [], explicitDefault: null })).toBeNull();
  });
});

describe("provider readiness for new chats", () => {
  function entry(
    provider: string,
    models: AgentModelDefinition[] | undefined,
    authStatus?: "authenticated" | "unauthenticated" | "unknown",
  ): ProviderSnapshotEntry {
    return {
      provider,
      enabled: true,
      status: "ready",
      models,
      ...(authStatus ? { authStatus } : {}),
    };
  }
  const model = (provider: string, id: string, isDefault = false): AgentModelDefinition => ({
    provider,
    id,
    label: id,
    isDefault,
  });

  it.each(["claude", "codex", "agy", "opencode", "pi"])(
    "selects %s when it is the only authenticated provider with a selectable model",
    (provider) => {
      expect(
        resolveNewChatModel({
          entries: [entry(provider, [model(provider, "available", true)], "authenticated")],
          explicitDefault: null,
        }),
      ).toEqual({ providerId: provider, modelId: "available" });
    },
  );

  it("prefers a ready Antigravity model over an authenticated Claude model", () => {
    expect(
      resolveNewChatModel({
        entries: [
          entry("claude", [model("claude", "sonnet", true)], "authenticated"),
          entry("agy", [model("agy", "gemini", true)], "authenticated"),
        ],
        explicitDefault: null,
      }),
    ).toEqual({ providerId: "agy", modelId: "gemini" });
  });

  it("prefers open models over Claude when Antigravity is not ready", () => {
    expect(
      resolveNewChatModel({
        entries: [
          entry("claude", [model("claude", "sonnet", true)], "authenticated"),
          entry("open-models", [model("open-models", "llama3.1", true)], "authenticated"),
        ],
        explicitDefault: null,
      }),
    ).toEqual({ providerId: "open-models", modelId: "llama3.1" });
  });

  it("prioritizes Antigravity's actual provider ID over unknown providers", () => {
    const catalog = [
      entry("custom", [model("custom", "custom", true)], "authenticated"),
      entry("agy", [model("agy", "antigravity", true)], "authenticated"),
    ];
    for (const order of [catalog, catalog.toReversed()]) {
      expect(resolveNewChatModel({ entries: order, explicitDefault: null })).toEqual({
        providerId: "agy",
        modelId: "antigravity",
      });
    }
  });

  it("honors a usable explicit default even if another provider is authenticated", () => {
    expect(
      resolveNewChatModel({
        entries: [
          entry("claude", [model("claude", "sonnet")]),
          entry("codex", [model("codex", "gpt")], "authenticated"),
        ],
        explicitDefault: { providerId: "claude", modelId: "sonnet" },
      }),
    ).toEqual({ providerId: "claude", modelId: "sonnet" });
  });

  it("does not select an explicitly logged-out default and prefers authenticated over unknown", () => {
    const catalog = [
      entry("claude", [model("claude", "opus", true)], "unauthenticated"),
      entry("opencode", [
        { ...model("opencode", "free"), metadata: { cost: { input: 0, output: 0 } } },
      ]),
      entry("codex", [model("codex", "gpt", true)], "authenticated"),
    ];
    expect(
      resolveNewChatModel({
        entries: catalog,
        explicitDefault: { providerId: "claude", modelId: "opus" },
      }),
    ).toEqual({ providerId: "codex", modelId: "gpt" });
  });

  it("breaks unpriced provider and model ties deterministically", () => {
    const catalog = [
      entry("pi", [model("pi", "z"), model("pi", "a")], "authenticated"),
      entry("codex", [model("codex", "b"), model("codex", "a")], "authenticated"),
    ];
    for (const order of [catalog, catalog.toReversed()]) {
      expect(resolveNewChatModel({ entries: order, explicitDefault: null })).toEqual({
        providerId: "codex",
        modelId: "a",
      });
    }
  });

  it("keeps cheapest trusted pricing within the authenticated tier", () => {
    const catalog = [
      entry(
        "opencode",
        [
          { ...model("opencode", "large", true), metadata: { cost: { input: 2, output: 5 } } },
          { ...model("opencode", "small"), metadata: { cost: { input: 1, output: 1 } } },
        ],
        "authenticated",
      ),
    ];
    expect(resolveNewChatModel({ entries: catalog, explicitDefault: null })).toEqual({
      providerId: "opencode",
      modelId: "small",
    });
  });

  it("supports provider defaults without models but rejects invalid and hidden models", () => {
    expect(
      resolveNewChatModel({
        entries: [entry("codex", [], "authenticated")],
        explicitDefault: null,
      }),
    ).toEqual({ providerId: "codex", modelId: "" });
    const invalid = entry(
      "codex",
      [
        model("codex", "  "),
        model("other", "foreign"),
        { ...model("codex", "hidden"), isSelectable: false },
      ],
      "authenticated",
    );
    expect(resolveNewChatModel({ entries: [invalid], explicitDefault: null })).toBeNull();
  });

  it.each(["pi", "opencode"])(
    "does not treat %s's explicitly empty available-model catalog as a provider default",
    (provider) => {
      expect(
        resolveNewChatModel({
          entries: [entry(provider, [], "authenticated")],
          explicitDefault: null,
        }),
      ).toBeNull();
      expect(
        resolveNewChatModel({
          entries: [
            entry(provider, [], "authenticated"),
            entry("codex", [model("codex", "available", true)], "unknown"),
          ],
          explicitDefault: null,
        }),
      ).toEqual({ providerId: "codex", modelId: "available" });
    },
  );

  it("does not choose logged-out, unavailable or disabled providers", () => {
    const catalog = [
      entry("claude", [model("claude", "a")], "unauthenticated"),
      { ...entry("codex", [model("codex", "b")], "authenticated"), enabled: false },
      { ...entry("pi", [model("pi", "c")], "authenticated"), status: "error" as const },
    ];
    expect(resolveNewChatModel({ entries: catalog, explicitDefault: null })).toBeNull();
  });
});
