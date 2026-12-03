import { expect, test } from "vitest";
import { applyStreamEvent, createUserMessage, hydrateStreamState } from "./stream";

test("canonical authors enrich an optimistic message without creating a duplicate", () => {
  const optimistic = createUserMessage({
    clientMessageId: "draft-1",
    text: "Review",
    timestamp: new Date(0),
  });
  const author = { kind: "person", uid: "alice", label: "Alice" };
  const result = applyStreamEvent({
    tail: [optimistic],
    head: [],
    timestamp: new Date(1),
    event: {
      type: "timeline",
      provider: "codex",
      item: {
        type: "user_message",
        text: "Review",
        clientMessageId: "draft-1",
        messageId: "canonical-1",
        author,
      },
    },
  });
  expect(result.tail).toHaveLength(1);
  expect(result.tail[0]).toEqual(
    expect.objectContaining({ kind: "user_message", text: "Review", author }),
  );
});

test("history hydration and a live overlap keep the canonical author", () => {
  const author = { kind: "agent", agentId: "reviewer", label: "Reviewer" };
  const event = {
    type: "timeline",
    provider: "codex",
    item: {
      type: "user_message",
      text: "Review",
      clientMessageId: "shared",
      messageId: "canonical",
      author,
    },
  } as const;
  const history = hydrateStreamState([{ event, timestamp: new Date(1) }], { source: "canonical" });
  const initial = { tail: history, head: [] };
  const repeated = applyStreamEvent({
    tail: initial.tail,
    head: initial.head,
    timestamp: new Date(2),
    event,
  });
  expect([...repeated.tail, ...repeated.head]).toHaveLength(1);
  expect([...repeated.tail, ...repeated.head][0]).toEqual(
    expect.objectContaining({ text: "Review", author }),
  );
});

test("legacy canonical messages never invent an author", () => {
  const result = applyStreamEvent({
    tail: [],
    head: [],
    timestamp: new Date(0),
    event: {
      type: "timeline",
      provider: "claude",
      item: { type: "user_message", text: "Old message", messageId: "old" },
    },
  });
  expect(result.tail[0]).not.toHaveProperty("author");
});
