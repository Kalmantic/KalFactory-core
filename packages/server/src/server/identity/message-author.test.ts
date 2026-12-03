import { expect, test } from "vitest";
import { sessionMessageAuthor } from "./message-author.js";

const identity = { uid: "alice", email: "alice@example.test", emailVerified: true, expiresAt: 100 };

test("attribution snapshots the verified person rather than a client-provided display name", () => {
  expect(
    sessionMessageAuthor({ identity, clientId: "client-1", isOwner: true, nowSeconds: 1 }),
  ).toEqual({
    kind: "person",
    uid: "alice",
    email: "alice@example.test",
    emailVerified: true,
    label: "alice@example.test",
    isOwner: true,
  });
});

test("expired and unsigned sessions are recorded as unverified devices", () => {
  const device = { kind: "device", clientId: "client-1", label: "Unverified device" };
  expect(
    sessionMessageAuthor({ identity, clientId: "client-1", isOwner: true, nowSeconds: 100 }),
  ).toEqual(device);
  expect(
    sessionMessageAuthor({ identity: null, clientId: "client-1", isOwner: true, nowSeconds: 1 }),
  ).toEqual(device);
});

test("an account without email retains its verified uid and does not invent a name", () => {
  expect(
    sessionMessageAuthor({
      identity: { ...identity, email: null },
      clientId: "client-1",
      isOwner: false,
      nowSeconds: 1,
    }),
  ).toEqual({ kind: "person", uid: "alice", emailVerified: true, label: "alice", isOwner: false });
});
