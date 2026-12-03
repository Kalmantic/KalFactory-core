import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { experimental_createMCPClient } from "ai";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createFirebaseIdTokenVerifier } from "./identity/firebase-id-token.js";
import { PeopleStore } from "./identity/people-store.js";
import { PeopleService } from "./identity/people-service.js";
import { createTestopenKalsDaemon, type TestopenKalsDaemon } from "./test-utils/openkals-daemon.js";
import { DaemonClient, type WebSocketLike } from "@openkals/client/internal/daemon-client";
import { WebSocket } from "ws";
const sockets = new WeakMap<DaemonClient, WebSocket>();
const rawServerInfo = new WeakMap<DaemonClient, Record<string, unknown>[]>();

// Local RSA keypair exercises the real token verifier, not a production credential or model.
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
function token(uid: string): string {
  const now = Math.floor(Date.now() / 1000);
  const segments = [
    { alg: "RS256", kid: "local-test" },
    {
      sub: uid,
      email: `${uid}@example.test`,
      email_verified: true,
      aud: "local-test",
      iss: "https://securetoken.google.com/local-test",
      iat: now,
      auth_time: now,
      exp: now + 3600,
    },
  ].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"));
  const body = segments.join(".");
  return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey).toString("base64url")}`;
}

async function connect(daemon: TestopenKalsDaemon, clientId: string): Promise<DaemonClient> {
  const info: Record<string, unknown>[] = [];
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId,
    appVersion: "2.6.24",
    reconnect: { baseDelayMs: 1, maxDelayMs: 1 },
    webSocketFactory: (url, options) => {
      const socket = new WebSocket(url, options?.protocols, { headers: options?.headers });
      sockets.set(client, socket);
      socket.on("message", (data) => {
        const envelope = JSON.parse(data.toString());
        if (envelope.type === "session" && envelope.message?.payload?.status === "server_info") {
          info.push(envelope.message.payload);
        }
      });
      return socket as unknown as WebSocketLike;
    },
  });
  rawServerInfo.set(client, info);
  await client.connect();
  await client.fetchAgents();
  return client;
}

test("handshake credentials are distinct and never appear in a capabilities broadcast", async () => {
  let broadcast = () => {
    throw new Error("Test daemon is not ready");
  };
  const daemon = await createTestopenKalsDaemon({
    onTestWebSocketServerReady: (server) => {
      broadcast = () => server.updateServerCapabilities({ resumeCredentialTest: true });
    },
  });
  const clients: DaemonClient[] = [];
  try {
    for (const id of ["first", "second"]) clients.push(await connect(daemon, id));
    const [first, second] = clients.map((client) => rawServerInfo.get(client)!);
    expect(first[0].sessionResumeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second[0].sessionResumeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first[0].sessionResumeToken).not.toBe(second[0].sessionResumeToken);
    broadcast();
    await expect.poll(() => first.length).toBe(2);
    await expect.poll(() => second.length).toBe(2);
    expect(first[1]).not.toHaveProperty("sessionResumeToken");
    expect(second[1]).not.toHaveProperty("sessionResumeToken");
  } finally {
    for (const client of clients) await client.close();
    await daemon.close();
  }
});

async function messages(client: DaemonClient, agentId: string) {
  const timeline = await client.fetchAgentTimeline(agentId, { direction: "tail", limit: 100 });
  return timeline.entries.flatMap((row) => (row.item.type === "user_message" ? [row.item] : []));
}

test("two verified clients retain distinct authors through sign-out and a cold daemon restart", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "authorship-integration-"));
  const clients: DaemonClient[] = [];
  let daemon: TestopenKalsDaemon | undefined;
  const options = {
    openkalsHomeRoot: root,
    staticDir: root,
    cleanup: false,
    mcpEnabled: true,
    pluginsEnabled: false,
  };
  const peopleServiceFactory: NonNullable<
    Parameters<typeof createTestopenKalsDaemon>[0]
  >["peopleServiceFactory"] = async (input) => {
    const store = new PeopleStore({ openkalsHome: input.openkalsHome });
    await store.load();
    await store.setOwner({ uid: "alice", email: "alice@example.test" });
    return new PeopleService({
      store,
      logger: input.logger,
      verifier: createFirebaseIdTokenVerifier({
        projectId: "local-test",
        keys: { getKey: async (kid) => (kid === "local-test" ? publicKey : null) },
      }),
    });
  };
  try {
    daemon = await createTestopenKalsDaemon({ ...options, peopleServiceFactory });
    const alice = await connect(daemon, "alice-device");
    clients.push(alice);
    const bob = await connect(daemon, "bob-device");
    clients.push(bob);
    await alice.presentIdentity(token("alice"));
    await bob.presentIdentity(token("bob"));
    const policy = await alice.getSteering();
    await alice.setSteering({
      expectedRevision: policy.revision,
      policy: { allow: ["bob@example.test"], others: "ask" },
    });
    // A real client reconnect proves possession of its in-memory credential.
    await new Promise<void>((resolve) => {
      let disconnected = false;
      const unsubscribe = alice.subscribeConnectionStatus((state) => {
        if (state.status !== "connected") disconnected = true;
        else if (disconnected) {
          unsubscribe();
          resolve();
        }
      });
      sockets.get(alice)!.terminate();
    });
    await alice.fetchAgents();
    expect((await alice.listPeople()).canManage).toBe(true);
    const lookalike = await connect(daemon, "alice-device");
    clients.push(lookalike);
    const people = await lookalike.listPeople();
    expect(people.canManage).toBe(false);
    const lookalikeSession = people.people.find((person) => person.isYou)!.sessionId;
    await alice.decideSteering({ sessionId: lookalikeSession, decision: "allow" });
    const bobSession = people.people.find((person) => person.identity?.uid === "bob")!;
    await expect(
      lookalike.removePerson({ sessionId: bobSession.sessionId, block: true }),
    ).rejects.toMatchObject({ code: "not_owner" });
    const agent = await alice.createAgent({
      provider: "codex",
      cwd: root,
      title: "Authorship integration",
      initialPrompt: "Initial prompt by Alice",
    });
    await alice.waitForAgentUpsert(agent.id, (a) => a.status === "idle");
    await lookalike.sendMessage(agent.id, "Unverified lookalike");
    await lookalike.waitForAgentUpsert(agent.id, (a) => a.status === "idle");
    await bob.sendMessage(agent.id, "Bob review");
    await bob.waitForAgentUpsert(agent.id, (a) => a.status === "idle");
    const reviewer = await alice.createAgent({ provider: "codex", cwd: root, title: "Reviewer" });
    const mcp = await experimental_createMCPClient({
      transport: new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${daemon.port}/mcp/agents?callerAgentId=${reviewer.id}`),
        {
          requestInit: {
            headers: { Authorization: `Bearer ${daemon.daemon.agentManager.getMcpAuthToken()}` },
          },
        },
      ),
    });
    try {
      const result = await mcp.callTool({
        name: "send_agent_prompt",
        args: {
          agentId: agent.id,
          prompt: "Review from another agent",
          background: false,
          notifyOnFinish: false,
        },
      });
      expect(result.isError).not.toBe(true);
    } finally {
      await mcp.close();
    }
    const ownerApproval = await connect(daemon, "alice-approval-device");
    clients.push(ownerApproval);
    await ownerApproval.presentIdentity(token("alice"));
    const unsignedSessionId = (await alice.listPeople()).people.find(
      (person) => person.isYou,
    )!.sessionId;
    await alice.clearIdentity();
    expect((await alice.getSteering()).access.canSteer).toBe(false);
    await ownerApproval.decideSteering({ sessionId: unsignedSessionId, decision: "allow" });
    await alice.sendMessage(agent.id, "Signed out follow-up");
    await alice.waitForAgentUpsert(agent.id, (a) => a.status === "idle");
    const before = await messages(alice, agent.id);
    expect(before.map((m) => m.author)).toEqual([
      expect.objectContaining({ kind: "person", uid: "alice", isOwner: true }),
      expect.objectContaining({ kind: "device", clientId: "alice-device" }),
      expect.objectContaining({ kind: "person", uid: "bob", isOwner: false }),
      { kind: "agent", agentId: reviewer.id, label: "Reviewer" },
      expect.objectContaining({ kind: "device", clientId: "alice-device" }),
    ]);
    expect(before.map((m) => m.text)).toEqual([
      "Initial prompt by Alice",
      "Unverified lookalike",
      "Bob review",
      "Review from another agent",
      "Signed out follow-up",
    ]);
    for (const client of clients) await client.close();
    await daemon.close();
    daemon = await createTestopenKalsDaemon({ ...options, peopleServiceFactory });
    const reopened = await connect(daemon, "reopened");
    clients.push(reopened);
    expect(await messages(reopened, agent.id)).toEqual(before);
  } finally {
    for (const client of clients) await client.close().catch(() => undefined);
    await daemon?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
