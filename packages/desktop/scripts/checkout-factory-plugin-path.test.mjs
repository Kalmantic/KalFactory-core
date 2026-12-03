import { describe, expect, it } from "vitest";
import {
  factoryPluginCheckoutCandidates,
  isParkedOverlayBranch,
  resolveFactoryPluginCheckout,
} from "./checkout-factory-plugin-path.mjs";

const overlay = "local-dirty-overlay-20260909";
const pairedHost = "/Users/k/work/Software-Factory-Core-0791-local-e2e";
const pairedPlugin = "/Users/k/work/Software-Factory-Plugins-0791-local-e2e";
const canonicalPlugin = "/Users/k/work/Software-Factory-Plugins";

describe("pack plugin checkout pairing", () => {
  it("prefers the paired plugin worktree over a parked overlay sibling", () => {
    expect(factoryPluginCheckoutCandidates(pairedHost)).toEqual([pairedPlugin, canonicalPlugin]);
    expect(
      resolveFactoryPluginCheckout(
        pairedHost,
        {},
        {
          exists: (root) => root === pairedPlugin || root === canonicalPlugin,
          currentBranch: (root) => (root === canonicalPlugin ? overlay : "main"),
        },
      ),
    ).toBe(pairedPlugin);
    expect(isParkedOverlayBranch(overlay)).toBe(true);
  });
});
