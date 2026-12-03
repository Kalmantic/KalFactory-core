import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  PeopleService,
  type PeopleConnection,
  type PeopleRequestContext,
} from "./people-service.js";
import { PeopleStore, PEOPLE_FILE_NAME } from "./people-store.js";

let home: string;
let store: PeopleStore;
let service: PeopleService;
let now: number;
let connections: PeopleConnection[];

function person(id: string, input: Partial<PeopleConnection> = {}): PeopleConnection {
  return {
    sessionId: id,
    clientId: id,
    clientType: "browser",
    transport: "direct",
    local: false,
    trustedLocalDesktop: false,
    connectedAt: new Date(0),
    deviceType: "web",
    focusedAgentId: null,
    identity: { uid: id, email: `${id}@example.test`, emailVerified: true, expiresAt: 200 },
    ...input,
  };
}
function context(caller = connections[0]): PeopleRequestContext {
  return {
    caller,
    listConnections: () => connections,
    bindIdentity: () => {
      throw new Error("Unused identity port");
    },
    canBindIdentity: () => true,
    rejectCaller: async () => undefined,
    removeSession: async () => false,
    notifyChanged: () => undefined,
  };
}
beforeEach(async () => {
  now = 100;
  home = await mkdtemp(path.join(tmpdir(), "steering-service-"));
  store = new PeopleStore({ openkalsHome: home });
  await store.load();
  await store.setOwner({ uid: "owner", email: "owner@example.test" });
  service = new PeopleService({
    store,
    verifier: null,
    logger: pino({ level: "silent" }),
    nowSeconds: () => now,
  });
  connections = [person("owner"), person("bob"), person("device", { identity: null })];
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

test("only a fresh owner or the trusted desktop manages policy; owner protection uses uid", async () => {
  expect(service.canManage(connections[0])).toBe(true);
  const impostor = person("impostor", {
    identity: { uid: "impostor", email: "owner@example.test", emailVerified: true, expiresAt: 200 },
  });
  expect(service.canManage(impostor)).toBe(false);
  const result = await service.handle(
    {
      type: "daemon.steering.decide.request",
      requestId: "deny-owner",
      sessionId: "owner",
      decision: "block",
    },
    context(),
  );
  expect(result).toMatchObject({ payload: { ok: false, error: { code: "cannot_edit_owner" } } });
  now = 200;
  expect(service.canManage(connections[0])).toBe(false);
  expect(service.getSteeringAccess(connections[0])).toEqual({
    canSteer: false,
    status: "identity_expired",
  });
  expect(service.canManage(person("desktop", { identity: null, trustedLocalDesktop: true }))).toBe(
    true,
  );
});

test("typed emails match only verified, unexpired identities", async () => {
  const policy = store.getSteeringPolicy();
  await store.setSteeringPolicy({
    expectedRevision: policy.revision,
    allow: ["BOB@example.test"],
    others: "block",
  });
  expect(service.getSteeringAccess(connections[1])).toEqual({ canSteer: true, status: "approved" });
  const unverified = person("bob", {
    identity: { uid: "bob", email: "bob@example.test", emailVerified: false, expiresAt: 200 },
  });
  expect(service.getSteeringAccess(unverified)).toEqual({ canSteer: false, status: "viewer" });
  now = 200;
  expect(service.getSteeringAccess(connections[1])).toEqual({
    canSteer: false,
    status: "identity_expired",
  });
});

test("device approvals are session-only and a no-op settings save never revokes them", async () => {
  await service.handle(
    {
      type: "daemon.steering.decide.request",
      requestId: "allow",
      sessionId: "device",
      decision: "allow",
    },
    context(),
  );
  expect(service.getSteeringAccess(connections[2])).toEqual({ canSteer: true, status: "approved" });
  const coldStore = new PeopleStore({ openkalsHome: home });
  await coldStore.load();
  const restarted = new PeopleService({
    store: coldStore,
    verifier: null,
    logger: pino({ level: "silent" }),
    nowSeconds: () => now,
  });
  expect(restarted.getSteeringAccess(connections[2])).toEqual({
    canSteer: false,
    status: "pending",
  });
  const policy = store.getSteeringPolicy();
  await service.handle(
    {
      type: "daemon.steering.set.request",
      requestId: "same",
      expectedRevision: policy.revision,
      policy: { allow: [], others: "ask" },
    },
    context(),
  );
  expect(store.getSteeringPolicy().revision).toBe(policy.revision);
  expect(service.getSteeringAccess(connections[2]).canSteer).toBe(true);
  service.forgetSessionSteering("device");
  expect(service.getSteeringAccess(connections[2])).toEqual({ canSteer: false, status: "pending" });
});

test("blocking keeps a person connected as a viewer and allowing them clears the denial", async () => {
  await service.handle(
    {
      type: "daemon.steering.decide.request",
      requestId: "allow",
      sessionId: "bob",
      decision: "allow",
    },
    context(),
  );
  await service.handle(
    {
      type: "daemon.steering.decide.request",
      requestId: "block",
      sessionId: "bob",
      decision: "block",
    },
    context(),
  );
  expect(service.getSteeringAccess(connections[1])).toEqual({ canSteer: false, status: "viewer" });
  expect(store.getSteeringPolicy().allow).toEqual([]);
  const cold = new PeopleStore({ openkalsHome: home });
  await cold.load();
  const reopened = new PeopleService({
    store: cold,
    verifier: null,
    logger: pino({ level: "silent" }),
    nowSeconds: () => now,
  });
  expect(
    reopened.getSteeringAccess(person("new-device", { identity: connections[1].identity })),
  ).toEqual({ canSteer: false, status: "viewer" });
  await service.handle(
    {
      type: "daemon.steering.decide.request",
      requestId: "reallow",
      sessionId: "bob",
      decision: "allow",
    },
    context(),
  );
  expect(store.getSteeringPolicy().deniedUids).toEqual([]);
  expect(service.getSteeringAccess(connections[1]).canSteer).toBe(true);
});

test("a failed saved approval never grants transient in-memory control", async () => {
  await rm(path.join(home, PEOPLE_FILE_NAME));
  await mkdir(path.join(home, PEOPLE_FILE_NAME));
  await expect(
    service.handle(
      {
        type: "daemon.steering.decide.request",
        requestId: "allow",
        sessionId: "bob",
        decision: "allow",
      },
      context(),
    ),
  ).rejects.toThrow();
  expect(service.getSteeringAccess(connections[1])).toEqual({ canSteer: false, status: "pending" });
  expect(store.getSteeringPolicy().allow).toEqual([]);
});

test("changing owner resets approvals and rejects decisions admitted under the former owner", async () => {
  await store.allowSteeringAccount({
    uid: "bob",
    email: "bob@example.test",
    expectedOwnerUid: "owner",
  });
  await store.setOwner({ uid: "new-owner", email: "new@example.test" });
  expect(store.getSteeringPolicy()).toMatchObject({ allow: [], others: "ask", deniedUids: [] });
  await expect(
    store.allowSteeringAccount({
      uid: "bob",
      email: "bob@example.test",
      expectedOwnerUid: "owner",
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(service.getSteeringAccess(connections[0])).toEqual({ canSteer: false, status: "pending" });
});

test("permission snapshots cannot mutate the store and unowned hosts retain trusted-session behavior", async () => {
  const policy = store.getSteeringPolicy();
  const saved = await store.setSteeringPolicy({
    expectedRevision: policy.revision,
    allow: ["bob@example.test"],
    others: "block",
  });
  saved.allow.push("impostor@example.test");
  expect(store.getSteeringPolicy().allow).toEqual(["bob@example.test"]);
  await store.setOwner(null);
  expect(service.getSteeringAccess(connections[2])).toEqual({
    canSteer: true,
    status: "unmanaged",
  });
});
