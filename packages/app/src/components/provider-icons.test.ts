import { describe, expect, it } from "vitest";
import { GenericProviderIcon, getProviderIcon } from "./provider-icons";

describe("getProviderIcon", () => {
  it("uses the neutral generic icon for every provider while the approved manifest is empty", () => {
    for (const provider of ["claude", "codex", "cursor", "amp-acp", "custom-provider"]) {
      expect(getProviderIcon(provider)).toBe(GenericProviderIcon);
    }
  });
});
