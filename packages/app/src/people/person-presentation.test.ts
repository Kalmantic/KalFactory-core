import { describe, expect, it } from "vitest";
import {
  canRemovePerson,
  personDeviceKind,
  personEmail,
  personInitial,
  sortPeople,
} from "./person-presentation";

describe("person presentation", () => {
  it("names the device from the hello and the heartbeat", () => {
    expect(personDeviceKind({ sessionId: "a", clientType: "cli" })).toBe("cli");
    expect(personDeviceKind({ sessionId: "a", clientType: "mcp" })).toBe("cli");
    expect(personDeviceKind({ sessionId: "a", clientType: "mobile", deviceType: "mobile" })).toBe(
      "phone",
    );
    expect(
      personDeviceKind({ sessionId: "a", clientType: "mobile", deviceType: "web", local: true }),
    ).toBe("thisComputer");
    expect(personDeviceKind({ sessionId: "a", clientType: "mobile", deviceType: "web" })).toBe(
      "browser",
    );
    expect(personDeviceKind({ sessionId: "a", clientType: "mobile", deviceType: null })).toBe(
      "unknown",
    );
  });

  it("shows an email only when one was verified into the session", () => {
    expect(
      personEmail({
        sessionId: "a",
        identity: { uid: "u", email: " a@b.co ", emailVerified: true },
      }),
    ).toBe("a@b.co");
    expect(personEmail({ sessionId: "a", identity: null })).toBeNull();
    expect(
      personEmail({
        sessionId: "a",
        identity: { uid: "u", email: "owner@example.test", emailVerified: false },
      }),
    ).toBeNull();
    expect(
      personEmail({ sessionId: "a", identity: { uid: "u", email: "owner@example.test" } }),
    ).toBeNull();
    expect(personInitial("kashi@example.com")).toBe("K");
  });

  it("lists the owner first, then you, then others by connect time", () => {
    const sorted = sortPeople([
      { sessionId: "late", connectedAt: "2026-11-15T02:00:00Z" },
      { sessionId: "you", isYou: true, connectedAt: "2026-11-15T03:00:00Z" },
      { sessionId: "early", connectedAt: "2026-11-15T01:00:00Z" },
      { sessionId: "owner", isOwner: true, connectedAt: "2026-11-15T04:00:00Z" },
    ]);
    expect(sorted.map((person) => person.sessionId)).toEqual(["owner", "you", "early", "late"]);
  });

  it("offers remove only to a manager, and never on your row or the owner's", () => {
    expect(canRemovePerson({ sessionId: "local", steeringStatus: "owner" }, true)).toBe(false);
    expect(canRemovePerson({ sessionId: "a" }, true)).toBe(true);
    expect(canRemovePerson({ sessionId: "a" }, false)).toBe(false);
    expect(canRemovePerson({ sessionId: "a", isYou: true }, true)).toBe(false);
    expect(canRemovePerson({ sessionId: "a", isOwner: true }, true)).toBe(false);
  });
});
