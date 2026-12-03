import { describe, expect, it } from "vitest";
import {
  FUNCTIONAL_COLOR_BOUNDARIES,
  functionalColorBoundaryFor,
  type FunctionalColorSurface,
} from "./functional-color-boundaries";

const APPROVED_SURFACES: readonly FunctionalColorSurface[] = [
  "terminal",
  "syntax",
  "diff",
  "chart",
  "browser-media",
  "camera-scanner-overlay",
  "os-owned-control",
];

describe("Quiet Factory functional-color boundaries", () => {
  it("classifies the exhaustive approved surface list with a role and reason", () => {
    expect(FUNCTIONAL_COLOR_BOUNDARIES.map(({ surface }) => surface)).toEqual(APPROVED_SURFACES);
    expect(new Set(FUNCTIONAL_COLOR_BOUNDARIES.map(({ surface }) => surface)).size).toBe(
      APPROVED_SURFACES.length,
    );
    for (const boundary of FUNCTIONAL_COLOR_BOUNDARIES) {
      expect(boundary).toEqual({
        surface: boundary.surface,
        role: expect.stringMatching(/\S/),
        reason: expect.stringMatching(/\S/),
      });
    }
  });

  it("fails closed when a caller requests an unclassified surface", () => {
    expect(() => functionalColorBoundaryFor("status" as FunctionalColorSurface)).toThrow(
      "Unclassified functional-color surface: status",
    );
  });
});
