import { describe, expect, it } from "vitest";
import { resolveButtonVisualVariant } from "./button";

describe("resolveButtonVisualVariant", () => {
  it.each(["default", "destructive"] as const)(
    "uses a neutral secondary treatment for a disabled %s button",
    (variant) => {
      expect(resolveButtonVisualVariant(variant, true)).toBe("secondary");
    },
  );

  it.each(["default", "secondary", "outline", "ghost", "destructive"] as const)(
    "preserves the %s treatment while the action is enabled",
    (variant) => {
      expect(resolveButtonVisualVariant(variant, false)).toBe(variant);
    },
  );

  it.each(["secondary", "outline", "ghost"] as const)(
    "does not add accent to a disabled %s button",
    (variant) => {
      expect(resolveButtonVisualVariant(variant, true)).toBe(variant);
    },
  );
});
