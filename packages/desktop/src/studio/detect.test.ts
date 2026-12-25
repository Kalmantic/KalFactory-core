import { describe, expect, it } from "vitest";

import { recommend, type FoundAgent } from "./detect.js";

function agent(partial: Partial<FoundAgent> & Pick<FoundAgent, "id">): FoundAgent {
  return {
    name: partial.id,
    kind: "cli",
    version: "1",
    ready: false,
    detail: "",
    ...partial,
  };
}

describe("recommend", () => {
  it("prefers signed-in Antigravity", () => {
    expect(
      recommend([
        agent({ id: "codex", ready: true }),
        agent({ id: "agy", ready: true }),
        agent({ id: "claude", ready: true }),
      ]),
    ).toBe("agy");
  });

  it("never recommends Claude, and falls through to a local server", () => {
    expect(
      recommend([
        agent({ id: "claude", ready: true }),
        agent({ id: "ollama", kind: "server", ready: true }),
      ]),
    ).toBe("ollama");
  });
});
