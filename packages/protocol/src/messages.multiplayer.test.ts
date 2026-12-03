import { describe, expect, it } from "vitest";
import { WSOutboundMessageSchema as GeneratedWSOutboundMessageSchema } from "./generated/validation/ws-outbound.aot.js";
import {
  ServerInfoStatusPayloadSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "./messages";

const peopleList = {
  type: "daemon.people.list.response",
  payload: {
    requestId: "r1",
    people: [
      {
        sessionId: "sess-1",
        clientType: "mobile",
        deviceType: "web",
        transport: "direct",
        local: true,
        connectedAt: "2026-11-15T00:00:00.000Z",
        focusedAgentId: null,
        identity: { uid: "uid-1", email: "owner@example.com", emailVerified: true },
        isOwner: true,
        isYou: true,
      },
      { sessionId: "sess-2", clientType: "watch", transport: "satellite", identity: null },
    ],
    blocked: [{ id: "blk_1", clientId: "cid", blockedAt: "2026-11-15T00:00:00.000Z" }],
    canManage: true,
    hasOwner: true,
  },
};

describe("multiplayer protocol", () => {
  it("parses each request", () => {
    for (const message of [
      { type: "daemon.owner.set.request", requestId: "r", owner: { uid: "u", email: null } },
      { type: "daemon.owner.set.request", requestId: "r", owner: null },
      { type: "daemon.identity.present.request", requestId: "r", idToken: "a.b.c" },
      { type: "daemon.people.list.request", requestId: "r" },
      { type: "daemon.people.remove.request", requestId: "r", sessionId: "s", block: true },
      { type: "daemon.people.unblock.request", requestId: "r", blockId: "blk_1" },
    ]) {
      expect(SessionInboundMessageSchema.safeParse(message).success).toBe(true);
    }
  });

  it("refuses an empty token", () => {
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "daemon.identity.present.request",
        requestId: "r",
        idToken: "",
      }).success,
    ).toBe(false);
  });

  it("parses a people list with values this app does not know yet", () => {
    expect(SessionOutboundMessageSchema.safeParse(peopleList).success).toBe(true);
    expect(
      GeneratedWSOutboundMessageSchema.safeParse({ type: "session", message: peopleList }).success,
    ).toBe(true);
  });

  it("parses the push events", () => {
    for (const message of [
      { type: "daemon.people.changed", payload: {} },
      { type: "daemon.people.removed", payload: { blocked: true } },
      {
        type: "daemon.identity.present.response",
        payload: { requestId: "r", ok: false, error: { code: "unsupported", message: "x" } },
      },
    ]) {
      expect(GeneratedWSOutboundMessageSchema.safeParse({ type: "session", message }).success).toBe(
        true,
      );
    }
  });

  it("server_info without the multiplayer flag still parses", () => {
    const parsed = ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "srv",
      features: {},
    });
    expect(parsed.features?.multiplayer).toBeUndefined();
  });
});
