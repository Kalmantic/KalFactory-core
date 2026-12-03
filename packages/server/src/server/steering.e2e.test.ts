import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { createTestopenKalsDaemon } from "./test-utils/openkals-daemon.js";
import { PeopleStore } from "./identity/people-store.js";
import { PeopleService } from "./identity/people-service.js";
import { createFirebaseIdTokenVerifier } from "./identity/firebase-id-token.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
function token(uid: string): string {
  const now = Math.floor(Date.now() / 1000);
  const body = [
    { alg: "RS256", kid: "steering" },
    {
      sub: uid,
      email: `${uid}@example.test`,
      email_verified: true,
      aud: "steering",
      iss: "https://securetoken.google.com/steering",
      iat: now,
      auth_time: now,
      exp: now + 3600,
    },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey).toString("base64url")}`;
}

test("only owner-approved people can start and message agents, and policy changes revoke them live", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "steering-e2e-"));
  const daemon = await createTestopenKalsDaemon({
    peopleServiceFactory: async ({ openkalsHome, logger }) => {
      const store = new PeopleStore({ openkalsHome });
      await store.load();
      await store.setOwner({ uid: "alice", email: "alice@example.test" });
      return new PeopleService({
        store,
        logger,
        verifier: createFirebaseIdTokenVerifier({
          projectId: "steering",
          keys: { getKey: async () => publicKey },
        }),
      });
    },
  });
  const clients = ["alice", "bob", "device"].map(
    (clientId) => new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, clientId }),
  );
  const [alice, bob, device] = clients;
  try {
    await Promise.all(clients.map((client) => client.connect()));
    await alice.presentIdentity(token("alice"));
    await bob.presentIdentity(token("bob"));
    expect((await bob.getSteering()).access).toEqual({ canSteer: false, status: "pending" });
    const pending = await alice.getSteering();
    expect(pending.pending.map((person) => person.identity?.uid ?? "device").sort()).toEqual([
      "bob",
      "device",
    ]);
    await expect(
      bob.createAgent({ provider: "codex", cwd: directory, initialPrompt: "Not approved" }),
    ).rejects.toMatchObject({ code: "steer_pending_approval" });
    await expect(
      bob.setSteering({
        expectedRevision: pending.revision,
        policy: { allow: ["bob@example.test"], others: "block" },
      }),
    ).rejects.toMatchObject({ code: "not_owner" });
    const bobSession = pending.pending.find((person) => person.identity?.uid === "bob")!.sessionId;
    const deviceSession = pending.pending.find((person) => person.identity === null)!.sessionId;
    await alice.decideSteering({ sessionId: bobSession, decision: "allow" });
    expect((await bob.getSteering()).access).toEqual({ canSteer: true, status: "approved" });
    const agent = await bob.createAgent({
      provider: "codex",
      cwd: directory,
      title: "Approved synthetic agent",
    });
    await alice.decideSteering({ sessionId: deviceSession, decision: "allow" });
    await device.sendMessage(agent.id, "Approved device follow-up");
    await device.waitForAgentUpsert(agent.id, (a) => a.status === "idle");
    const beforeRevoke = await alice.getSteering();
    await alice.setSteering({
      expectedRevision: beforeRevoke.revision,
      policy: { allow: [], others: "block" },
    });
    expect((await bob.getSteering()).access).toEqual({ canSteer: false, status: "viewer" });
    expect((await device.getSteering()).access).toEqual({ canSteer: false, status: "viewer" });
    await expect(bob.sendMessage(agent.id, "Blocked follow-up")).rejects.toMatchObject({
      code: "not_allowed_to_steer",
    });
    await expect(bob.cancelAgent(agent.id)).rejects.toMatchObject({ code: "not_allowed_to_steer" });
    await expect(
      bob.respondToPermissionAndWait(agent.id, "unapproved-permission", { behavior: "allow" }),
    ).rejects.toMatchObject({ code: "not_allowed_to_steer" });
    await expect(bob.getDaemonConfig()).rejects.toMatchObject({ code: "not_allowed_to_steer" });
    const leakedConfigEvents: unknown[] = [];
    const stopWatching = bob.on("status", (message) => {
      if (message.type === "status" && message.payload.status === "daemon_config_changed")
        leakedConfigEvents.push(message);
    });
    await alice.patchDaemonConfig({ pluginsEnabled: true });
    // A reply on Bob's socket is an ordering barrier for any prior broadcast.
    await bob.fetchAgents();
    stopWatching();
    expect(leakedConfigEvents).toEqual([]);
    await writeFile(path.join(directory, "shared.txt"), "Shared project evidence");
    expect(Buffer.from((await bob.readFile(directory, "shared.txt")).bytes).toString()).toBe(
      "Shared project evidence",
    );
    await expect(bob.readFile(daemon.openkalsHome, "people.json")).rejects.toMatchObject({
      code: "not_allowed_to_steer",
    });
    const mcpResponse = await fetch(`http://127.0.0.1:${daemon.port}/mcp/agents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "unapproved", version: "1" },
        },
      }),
    });
    expect(mcpResponse.status).toBe(401);
    await mcpResponse.body?.cancel();
    expect((await bob.fetchAgents()).entries.map((row) => row.agent.id)).toContain(agent.id);
    await expect(
      alice.decideSteering({
        sessionId: (await alice.listPeople()).people.find((person) => person.isYou)!.sessionId,
        decision: "block",
      }),
    ).rejects.toMatchObject({ code: "cannot_edit_owner" });
    expect((await alice.getSteering()).access).toEqual({ canSteer: true, status: "owner" });
    // A device grant cannot be carried into a different signed-in identity.
    await alice.decideSteering({ sessionId: deviceSession, decision: "allow" });
    expect((await device.getSteering()).access.canSteer).toBe(true);
    await device.presentIdentity(token("charlie"));
    expect((await device.getSteering()).access).toEqual({ canSteer: false, status: "viewer" });
    await device.clearIdentity();
    expect((await device.getSteering()).access.canSteer).toBe(false);
  } finally {
    for (const client of clients) await client.close();
    await daemon.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
