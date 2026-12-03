import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import pino from "pino";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestopenKalsDaemon } from "../test-utils/openkals-daemon.js";
import { createFirebaseIdTokenVerifier } from "../identity/firebase-id-token.js";
import { PeopleService } from "../identity/people-service.js";
import { PeopleStore } from "../identity/people-store.js";
import type { VoiceAssistantWebSocketServer } from "../websocket-server.js";
import { PluginRuntime } from "./runtime.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

function identityToken(uid: string): string {
  const now = Math.floor(Date.now() / 1000);
  const body = [
    { alg: "RS256", kid: "caller-test" },
    {
      sub: uid,
      email: `${uid}@example.test`,
      email_verified: true,
      aud: "caller-test",
      iss: "https://securetoken.google.com/caller-test",
      iat: now,
      auth_time: now,
      exp: now + 3600,
    },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey).toString("base64url")}`;
}

const PLUGIN_SOURCE = `
import {defineRpc,type PluginContext} from "@openkals/plugin";
import {z} from "zod";
let writes=0;
let release: (()=>void)|null=null;
const inspect=defineRpc({name:"inspect",access:"read",input:z.object({hold:z.boolean().optional(),caller:z.unknown().optional()}),output:z.unknown()});
const progress=defineRpc({name:"progress",access:"read",input:z.object({}),output:z.object({held:z.boolean()})});
const releaseCall=defineRpc({name:"release",input:z.object({}),output:z.object({released:z.boolean()})});
const ordinary=defineRpc({name:"unmarked.get",input:z.object({}),output:z.unknown()});
const write=defineRpc({name:"write",access:"steer",input:z.object({}),output:z.unknown()});
const indirect=defineRpc({name:"indirect",access:"read",input:z.object({agentId:z.string()}),output:z.unknown()});
const defer=defineRpc({name:"defer",access:"read",input:z.object({agentId:z.string()}),output:z.unknown()});
const deferredStatus=defineRpc({name:"deferred.status",access:"read",input:z.object({}),output:z.unknown()});
let deferredState="idle";
export default function contribute(plugin:PluginContext){
 plugin.handle(inspect,async(input,context)=>{
  if(input.hold)await new Promise<void>(resolve=>{release=resolve;});
  const caller=context.caller;
  return {caller,writes,inputCaller:input.caller??null,frozen:Object.isFrozen(context)&&Object.isFrozen(caller)&&(!caller?.identity||Object.isFrozen(caller.identity))};
 });
 plugin.handle(progress,()=>({held:release!==null}));
 plugin.handle(releaseCall,()=>{const resolve=release;release=null;resolve?.();return {released:resolve!==null};});
 plugin.handle(ordinary,()=>({writes:++writes}));
 plugin.handle(write,()=>({writes:++writes}));
 plugin.handle(indirect,async(input,{openkals})=>{await openkals.agents.ref(input.agentId).send("Read-only injection");return {sent:true};});
 plugin.handle(defer,(input,{openkals})=>{deferredState="pending";setTimeout(()=>{void openkals.agents.ref(input.agentId).send("Deferred read-only injection").then(()=>{deferredState="sent";},()=>{deferredState="blocked";});},1);return {queued:true};});
 plugin.handle(deferredStatus,()=>({state:deferredState}));
 return ()=>undefined;
}`;

async function createCallerPlugin(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "plugin-caller-"));
  await writeFile(
    path.join(directory, "openkals-plugin.json"),
    JSON.stringify({ id: "caller-test" }),
  );
  await writeFile(path.join(directory, "index.ts"), PLUGIN_SOURCE);
  return directory;
}

test("plugin callers are verified snapshots isolated across concurrent users; read scopes cannot write", async () => {
  const directory = await createCallerPlugin();
  let socketServer: VoiceAssistantWebSocketServer | undefined;
  const daemon = await createTestopenKalsDaemon({
    pluginsEnabled: true,
    onTestWebSocketServerReady: (server) => {
      socketServer = server;
    },
    peopleServiceFactory: async (input) => {
      const store = new PeopleStore({ openkalsHome: input.openkalsHome });
      await store.load();
      await store.setOwner({ uid: "alice", email: "alice@example.test" });
      return new PeopleService({
        store,
        logger: input.logger,
        verifier: createFirebaseIdTokenVerifier({
          projectId: "caller-test",
          keys: { getKey: async (kid) => (kid === "caller-test" ? publicKey : null) },
        }),
      });
    },
  });
  const clients = ["alice", "bob"].map(
    (clientId) => new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, clientId }),
  );
  const [alice, bob] = clients;
  try {
    await Promise.all(clients.map((client) => client.connect()));
    await alice.presentIdentity(identityToken("alice"));
    await alice.installDirectoryPlugin(directory);
    await bob.presentIdentity(identityToken("bob"));
    const policy = await alice.getSteering();
    await alice.setSteering({
      expectedRevision: policy.revision,
      policy: { allow: ["bob@example.test"], others: "ask" },
    });
    expect(alice.getLastServerInfoMessage()?.features?.pluginRpcCaller).toBe(true);
    const admitted = alice.invokePluginRpc("caller-test", "inspect", {
      hold: true,
      caller: { uid: "bob" },
    });
    void admitted.catch(() => undefined);
    await expect
      .poll(() => bob.invokePluginRpc("caller-test", "progress", {}))
      .toEqual({ held: true });
    const bobResult = await bob.invokePluginRpc("caller-test", "inspect", {
      caller: { uid: "alice", canSteer: true },
    });
    const ownerApproval = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      clientId: "alice-approval",
    });
    clients.push(ownerApproval);
    await ownerApproval.connect();
    await ownerApproval.presentIdentity(identityToken("alice"));
    const originalSessionId = (await alice.listPeople()).people.find(
      (person) => person.isYou,
    )!.sessionId;
    await alice.clearIdentity();
    await ownerApproval.decideSteering({ sessionId: originalSessionId, decision: "allow" });
    expect(await alice.invokePluginRpc("caller-test", "release", {})).toEqual({ released: true });
    const aliceResult = await admitted;
    expect(aliceResult).toMatchObject({
      caller: {
        clientId: "alice",
        identity: { uid: "alice", email: "alice@example.test", emailVerified: true },
        isOwner: true,
        canSteer: true,
      },
      frozen: true,
      inputCaller: { uid: "bob" },
    });
    expect(bobResult).toMatchObject({
      caller: {
        clientId: "bob",
        identity: { uid: "bob", email: "bob@example.test", emailVerified: true },
        isOwner: false,
        canSteer: true,
      },
      frozen: true,
      inputCaller: { uid: "alice", canSteer: true },
    });
    expect(await bob.invokePluginRpc("caller-test", "write", {})).toEqual({ writes: 1 });
    const ownSessionId = (await bob.listPeople()).people.find((person) => person.isYou)!.sessionId;
    const session = socketServer!
      .listTrustedSessions()
      .find((s) => s.getSessionId() === ownSessionId)!;
    const probeAgent = await alice.createAgent({
      provider: "codex",
      cwd: directory,
      title: "Scope probe",
    });
    session.setScopes(["plugin.rpc.invoke.request", "plugin.rpc.invoke.response"]);
    await expect(
      bob.invokePluginRpc("caller-test", "indirect", { agentId: probeAgent.id }),
    ).rejects.toThrow(/read-only|cannot steer/i);
    expect(await bob.invokePluginRpc("caller-test", "defer", { agentId: probeAgent.id })).toEqual({
      queued: true,
    });
    await expect
      .poll(() => bob.invokePluginRpc("caller-test", "deferred.status", {}))
      .toEqual({ state: "blocked" });
    const probeTimeline = await alice.fetchAgentTimeline(probeAgent.id, {
      direction: "tail",
      limit: 20,
    });
    expect(probeTimeline.entries.filter((row) => row.item.type === "user_message")).toEqual([]);
    expect(
      await ownerApproval.invokePluginRpc("caller-test", "indirect", { agentId: probeAgent.id }),
    ).toEqual({ sent: true });
    await expect(
      bob.invokePluginRpc("caller-test", "unmarked.get", { caller: { canSteer: true } }),
    ).rejects.toMatchObject({
      code: "not_allowed_to_steer",
    });
    await expect(bob.invokePluginRpc("caller-test", "write", {})).rejects.toMatchObject({
      code: "not_allowed_to_steer",
    });
    await expect(
      bob.invokePluginRpc("software-factory", "factory.squad.history.authorize", {}),
    ).rejects.toMatchObject({ code: "not_allowed_to_steer" });
    expect(await bob.invokePluginRpc("caller-test", "inspect", {})).toMatchObject({
      caller: { identity: { uid: "bob" }, canSteer: false },
      writes: 1,
    });
    expect(await alice.invokePluginRpc("caller-test", "inspect", {})).toMatchObject({
      caller: { identity: null, isOwner: false },
      writes: 1,
    });
  } finally {
    for (const client of clients) await client.close();
    await daemon.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);

test("the runtime snapshots caller input before IPC and internal calls do not inherit an actor", async () => {
  const directory = await createCallerPlugin();
  const runtime = new PluginRuntime(pino({ level: "silent" }));
  const daemon = await createTestopenKalsDaemon({
    pluginsEnabled: false,
    onTestWebSocketServerReady: (server) => runtime.bindopenKalsSessionHost(server),
  });
  try {
    await runtime.startPlugin("caller-direct", directory);
    const caller = {
      sessionId: "restricted-internal-caller",
      clientId: "bob-device",
      identity: { uid: "bob", email: "bob@example.test", emailVerified: true },
      isOwner: false,
      canSteer: false,
    };
    const pending = runtime.invoke("caller-direct", "inspect", {}, caller);
    caller.identity.uid = "alice";
    caller.canSteer = true;
    expect(await pending).toMatchObject({
      caller: { identity: { uid: "bob" }, isOwner: false, canSteer: false },
      frozen: true,
    });
    expect(await runtime.invoke("caller-direct", "inspect", {})).toMatchObject({ caller: null });
    expect(await runtime.invoke("caller-direct", "unmarked.get", {})).toEqual({ writes: 1 });
  } finally {
    await runtime.stopAll();
    await daemon.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
