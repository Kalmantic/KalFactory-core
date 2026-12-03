import { describe, expect, it } from "vitest";
import {
  factoryPluginCheckoutCandidates,
  hostRootFromDesktopAppPath,
  isParkedOverlayBranch,
  openkalsHostCheckoutCandidates,
  resolveFactoryPluginCheckout,
  resolveOpenkalsHostCheckout,
} from "./checkout-factory-plugin-path.js";

const overlay = "local-dirty-overlay-20260909";
const pairedHost = "/Users/k/work/Software-Factory-Core-0791-local-e2e";
const pairedPlugin = "/Users/k/work/Software-Factory-Plugins-0791-local-e2e";
const canonicalPlugin = "/Users/k/work/Software-Factory-Plugins";
const canonicalHost = "/Users/k/work/Software-Factory-Core";

describe("Factory checkout pairing", () => {
  it("pairs a suffixed host checkout with the matching plugin worktree first", () => {
    expect(hostRootFromDesktopAppPath(`${pairedHost}/packages/desktop`)).toBe(pairedHost);
    expect(factoryPluginCheckoutCandidates(pairedHost)).toEqual([pairedPlugin, canonicalPlugin]);
    expect(openkalsHostCheckoutCandidates(pairedPlugin)).toEqual([pairedHost, canonicalHost]);
  });

  it("keeps a canonical openKals clone on Software-Factory-Plugins", () => {
    expect(factoryPluginCheckoutCandidates(canonicalHost)).toEqual([canonicalPlugin]);
    expect(openkalsHostCheckoutCandidates(canonicalPlugin)).toEqual([canonicalHost]);
  });

  it("seeds the paired plugin instead of a parked overlay sibling", () => {
    const present = new Set([pairedPlugin, canonicalPlugin]);
    const branches = new Map([
      [pairedPlugin, "main"],
      [canonicalPlugin, overlay],
    ]);
    expect(
      resolveFactoryPluginCheckout(
        pairedHost,
        {},
        {
          exists: (root) => present.has(root),
          currentBranch: (root) => branches.get(root) ?? null,
        },
      ),
    ).toBe(pairedPlugin);
  });

  it("does not fall back onto a parked overlay sibling", () => {
    expect(
      resolveFactoryPluginCheckout(
        canonicalHost,
        {},
        {
          exists: (root) => root === canonicalPlugin,
          currentBranch: () => overlay,
        },
      ),
    ).toBe("");
    expect(
      resolveFactoryPluginCheckout(
        pairedHost,
        {},
        {
          exists: (root) => root === canonicalPlugin,
          currentBranch: (root) => (root === canonicalPlugin ? overlay : null),
        },
      ),
    ).toBe(pairedPlugin);
    expect(isParkedOverlayBranch(overlay)).toBe(true);
    expect(isParkedOverlayBranch("main")).toBe(false);
  });

  it("prefers OPENKALS_FACTORY_PLUGIN_SOURCE over sibling discovery", () => {
    expect(
      resolveFactoryPluginCheckout(pairedHost, {
        OPENKALS_FACTORY_PLUGIN_SOURCE: "/opt/factory-plugin",
      }),
    ).toBe("/opt/factory-plugin");
  });

  it("points plugin tests at the paired host instead of a parked overlay", () => {
    const present = new Set([pairedHost, canonicalHost]);
    const branches = new Map([
      [pairedHost, "main"],
      [canonicalHost, overlay],
    ]);
    expect(
      resolveOpenkalsHostCheckout(
        pairedPlugin,
        {},
        {
          exists: (root) => present.has(root),
          currentBranch: (root) => branches.get(root) ?? null,
        },
      ),
    ).toBe(pairedHost);
    expect(
      resolveOpenkalsHostCheckout(pairedPlugin, { OPENKALS_ROOT: "/opt/Software-Factory-Core" }),
    ).toBe("/opt/Software-Factory-Core");
  });
});
