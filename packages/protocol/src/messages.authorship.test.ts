import { expect, test } from "vitest";
import { AgentTimelineItemPayloadSchema } from "./messages.js";

test("timeline parsing retains the server-recorded message author", () => {
  const message = {
    type: "user_message",
    text: "Please review this change",
    messageId: "message-1",
    author: {
      kind: "person",
      uid: "person-alice",
      email: "alice@example.test",
      emailVerified: true,
      label: "alice@example.test",
      isOwner: true,
    },
  };
  expect(AgentTimelineItemPayloadSchema.parse(message)).toEqual(message);
});

test("a definite sign-out can clear the session identity without an invalid token", async () => {
  const { SessionInboundMessageSchema } = await import("./messages.js");
  const request = { type: "daemon.identity.present.request", requestId: "clear-1", idToken: null };
  expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
});

test("legacy and future authors remain parseable without inventing missing evidence", () => {
  const legacy = { type: "user_message", text: "Old prompt", messageId: "old" };
  expect(AgentTimelineItemPayloadSchema.parse(legacy)).toEqual(legacy);
  const future = { ...legacy, author: { kind: "automation", label: "Scheduled task" } };
  expect(AgentTimelineItemPayloadSchema.parse(future)).toEqual(future);
});

test("send requests never accept a client-supplied author", async () => {
  const { SessionInboundMessageSchema } = await import("./messages.js");
  const request = {
    type: "send_agent_message_request",
    requestId: "r",
    agentId: "agent",
    text: "Spoof",
  };
  expect(
    SessionInboundMessageSchema.parse({
      ...request,
      author: { kind: "person", uid: "owner", label: "Owner", isOwner: true },
    }),
  ).toEqual(request);
});
