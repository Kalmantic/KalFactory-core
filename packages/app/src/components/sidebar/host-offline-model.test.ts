import { describe, expect, it } from "vitest";
import {
  hasOnlyUnavailableHostConnections,
  isSidebarHostUnavailable,
  type SidebarHostConnectionFacts,
} from "./host-offline-model";

function facts(
  status: SidebarHostConnectionFacts["status"],
  connectionEpoch = 0,
  retrying = false,
): SidebarHostConnectionFacts {
  return { status, connectionEpoch, retrying };
}

describe("isSidebarHostUnavailable", () => {
  it("shows offline and failed connections with or without previous data", () => {
    expect(isSidebarHostUnavailable(facts("offline"))).toBe(true);
    expect(isSidebarHostUnavailable(facts("error", 1))).toBe(true);
  });

  it("keeps a reconnecting notice but does not call first connection offline", () => {
    expect(isSidebarHostUnavailable(facts("connecting", 1))).toBe(true);
    expect(isSidebarHostUnavailable(facts("connecting", 0, true))).toBe(true);
    expect(isSidebarHostUnavailable(facts("connecting"))).toBe(false);
    expect(isSidebarHostUnavailable(facts("online", 2))).toBe(false);
    expect(isSidebarHostUnavailable(facts("idle"))).toBe(false);
  });
});

describe("hasOnlyUnavailableHostConnections", () => {
  it("classifies first-connection failure only when every registered route failed", () => {
    const probes = new Map([
      ["direct", { status: "unavailable" }],
      ["relay", { status: "unavailable" }],
    ]);
    expect(hasOnlyUnavailableHostConnections(["direct", "relay"], probes)).toBe(true);
    expect(hasOnlyUnavailableHostConnections([], probes)).toBe(false);
    expect(hasOnlyUnavailableHostConnections(["direct", "missing"], probes)).toBe(false);
    expect(hasOnlyUnavailableHostConnections(["direct", "relay"], null)).toBe(false);
  });

  it("keeps pending and available routes in the loading or online path", () => {
    expect(
      hasOnlyUnavailableHostConnections(
        ["direct", "relay"],
        new Map([
          ["direct", { status: "unavailable" }],
          ["relay", { status: "pending" }],
        ]),
      ),
    ).toBe(false);
    expect(
      hasOnlyUnavailableHostConnections(
        ["direct", "relay"],
        new Map([
          ["direct", { status: "unavailable" }],
          ["relay", { status: "available" }],
        ]),
      ),
    ).toBe(false);
  });
});
