import { describe, expect, it } from "vitest";
import { compareProvidersByPopularity, sortProvidersByPopularity } from "./provider-popularity";

describe("compareProvidersByPopularity", () => {
  it("orders Antigravity, open models, Codex, Copilot, OpenCode, Pi, Claude, then ACP", () => {
    expect(
      ["pi", "zai", "agy", "copilot", "claude", "opencode", "codex", "open-models"].sort(
        compareProvidersByPopularity,
      ),
    ).toEqual(["agy", "open-models", "codex", "copilot", "opencode", "pi", "claude", "zai"]);
  });
});

describe("sortProvidersByPopularity", () => {
  it("does not drop a ready provider", () => {
    const sorted = sortProvidersByPopularity(
      [{ id: "omp" }, { id: "claude" }, { id: "custom-acp" }],
      (item) => item.id,
    );
    expect(sorted.map((item) => item.id)).toEqual(["claude", "custom-acp", "omp"]);
  });
});
