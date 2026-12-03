import { expect, test } from "vitest";
import { createUserMessage } from "@/types/stream";
import { shouldShowMessageAuthors } from "./message-authors";

const owner = createUserMessage({
  messageId: "one",
  timestamp: new Date(0),
  text: "Hello",
  author: { kind: "person", uid: "owner", label: "Owner", isOwner: true },
});
const legacy = createUserMessage({ messageId: "old", timestamp: new Date(0), text: "Old message" });

test("a complete owner-only conversation keeps author chrome quiet", () => {
  expect(shouldShowMessageAuthors({ tail: [owner], head: [], historyComplete: true })).toBe(false);
});

test("an unloaded history cannot establish owner-only authorship", () => {
  expect(shouldShowMessageAuthors({ tail: [owner], head: [], historyComplete: false })).toBe(true);
});

test("another person in the live head reveals both senders", () => {
  const member = createUserMessage({
    messageId: "two",
    timestamp: new Date(1),
    text: "Review",
    author: { kind: "person", uid: "member", label: "Member" },
  });
  expect(shouldShowMessageAuthors({ tail: [owner], head: [member], historyComplete: true })).toBe(
    true,
  );
});

test("agent and unverified-device messages retain visible attribution", () => {
  const agent = createUserMessage({
    messageId: "agent",
    timestamp: new Date(1),
    text: "Review",
    author: { kind: "agent", agentId: "reviewer", label: "Reviewer" },
  });
  const device = createUserMessage({
    messageId: "device",
    timestamp: new Date(1),
    text: "Review",
    author: { kind: "device", clientId: "phone", label: "Unverified device" },
  });
  expect(shouldShowMessageAuthors({ tail: [owner], head: [agent], historyComplete: true })).toBe(
    true,
  );
  expect(shouldShowMessageAuthors({ tail: [owner], head: [device], historyComplete: true })).toBe(
    true,
  );
});

test("mixed legacy history stays unknown rather than being attributed to the owner", () => {
  expect(shouldShowMessageAuthors({ tail: [legacy, owner], head: [], historyComplete: true })).toBe(
    true,
  );
  expect(shouldShowMessageAuthors({ tail: [legacy], head: [], historyComplete: true })).toBe(false);
});

test("a pending local message does not pretend to know its author", () => {
  const pending = createUserMessage({
    clientMessageId: "pending",
    timestamp: new Date(1),
    text: "Wait",
  });
  expect(shouldShowMessageAuthors({ tail: [owner], head: [pending], historyComplete: true })).toBe(
    false,
  );
});
