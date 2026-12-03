import { describe, expect, it } from "vitest";
import { resolveAgentTabIconProvider, resolveAgentTabLabel } from "./agent-tab-identity";

describe("agent tab identity", () => {
  it("shows a model family's icon across agent providers", () => {
    expect(resolveAgentTabIconProvider("opencode", "anthropic/claude-sonnet-4")).toBe("claude");
    expect(resolveAgentTabIconProvider("pi", "openai/gpt-5.4")).toBe("codex");
    expect(resolveAgentTabIconProvider("pi", "google/gemini-3")).toBe("gemini");
    expect(resolveAgentTabIconProvider("opencode", "custom/unknown")).toBe("opencode");
  });

  it("keeps an agent's own title and uses the project folder while unnamed", () => {
    expect(resolveAgentTabLabel("  Checkout review  ", "/work/payments")).toBe("Checkout review");
    expect(resolveAgentTabLabel("New Agent", "/work/payments/")).toBe("payments");
    expect(resolveAgentTabLabel(null, "C:\\work\\site")).toBe("site");
    expect(resolveAgentTabLabel(null, null)).toBeNull();
  });
});
