import { describe, expect, it } from "vitest";
import { compareProvidersByPopularity, sortProvidersByPopularity } from "./provider-popularity";

describe("compareProvidersByPopularity", () => {
  it("orders Claude, Codex, Copilot, Antigravity, OpenCode, Pi, then ACP", () => {
    expect(
      ["pi", "zai", "agy", "copilot", "claude", "opencode", "codex"].sort(
        compareProvidersByPopularity,
      ),
    ).toEqual(["claude", "codex", "copilot", "agy", "opencode", "pi", "zai"]);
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
