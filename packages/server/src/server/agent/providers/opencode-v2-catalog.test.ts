import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { mapOpenCodeV2Catalog } from "./opencode-agent.js";

/**
 * The v2 catalog mapping runs against the REAL listings captured from the
 * installed 2.3 (see .dev/opencode-v2-catalog-capture.json: 45 models, 3
 * providers including the user's custom OpenFactory provider, 7 agents).
 */
function capturedCatalog(): { models: unknown[]; providers: unknown[]; agents: unknown[] } {
  const capture = JSON.parse(
    readFileSync(
      "/Users/kmac/work/Software-Factory-Core/.dev/opencode-v2-catalog-capture.json",
      "utf8",
    ),
  ) as {
    models: { payload: { data: unknown[] } };
    providers: { payload: { data: unknown[] } };
    agents: { payload: { data: unknown[] } };
  };
  return {
    models: capture.models.payload.data,
    providers: capture.providers.payload.data,
    agents: capture.agents.payload.data,
  };
}

describe("opencode v2 catalog mapping", () => {
  test("maps the real captured listings into adapter models and modes", () => {
    const catalog = mapOpenCodeV2Catalog(capturedCatalog());
    expect(catalog.models).toHaveLength(45);

    const tidepool = catalog.models.find((model) => model.id === "opencode/tidepool-alpha-free");
    expect(tidepool).toBeDefined();
    expect(tidepool?.label).toBe("Tidepool Alpha Free");
    expect(tidepool?.description).toContain("OpenCode");
    // The six captured reasoning-effort variants become thinking options with
    // the shared Default entry first.
    expect(tidepool?.thinkingOptions?.map((option) => option.id)).toEqual([
      "default",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(tidepool?.defaultThinkingOptionId).toBe("default");
    expect(tidepool?.metadata).toMatchObject({
      providerId: "opencode",
      modelId: "tidepool-alpha-free",
      supportsToolCall: true,
      supportsAttachments: false,
      supportsReasoning: true,
      contextWindowMaxTokens: 1048576,
    });

    // The user's custom provider resolves with its provider name.
    const dedicated = catalog.models.find(
      (model) => model.id === "openfactory/dedicated/openfactory",
    );
    expect(dedicated?.metadata).toMatchObject({
      providerId: "openfactory",
      providerName: "OpenFactory",
    });

    expect(catalog.contextWindows.get("opencode/tidepool-alpha-free")).toBe(1048576);

    // Modes come from the selectable primary agents: build + plan.
    expect(catalog.modes.map((mode) => mode.id).sort()).toEqual(["build", "plan"]);
  });

  test("skips disabled models and disabled providers", () => {
    const catalog = mapOpenCodeV2Catalog({
      models: [
        {
          modelID: "kept",
          providerID: "p1",
          name: "Kept",
          enabled: true,
          limit: { context: 1000 },
        },
        {
          modelID: "off",
          providerID: "p1",
          name: "Off",
          enabled: false,
        },
        {
          modelID: "gone-provider",
          providerID: "p2",
          name: "Gone",
        },
      ],
      providers: [
        { id: "p1", name: "One", activation: "enabled" },
        { id: "p2", name: "Two", activation: "disabled" },
      ],
      agents: [{ id: "build", name: "Build", mode: "primary", hidden: false }],
    });
    expect(catalog.models.map((model) => model.id)).toEqual(["p1/kept"]);
    expect(catalog.contextWindows.get("p1/kept")).toBe(1000);
    expect(catalog.modes.map((mode) => mode.id)).toEqual(["build"]);
  });

  test("fails closed when the listings carry no usable models", () => {
    expect(() => mapOpenCodeV2Catalog({ models: [], providers: [], agents: [] })).toThrow(
      /no connected providers/,
    );
  });
});
