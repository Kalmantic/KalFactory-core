import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import {
  AGENT_RECOVERY_OWNER_RPC,
  AGENT_RECOVERY_OWNER_LABELS,
  AgentRecoveryOwnerRequestSchema,
} from "@openkals/plugin/server";
import { createFactoryWorkAuthorityRegistry } from "./factory-work-authority.js";
import { createQuotaRecoveryOwners, type QuotaRecoverySource } from "./quota-recovery-owner.js";

function fixture() {
  const registry = createFactoryWorkAuthorityRegistry();
  const listeners = new Set<(id: string) => void>();
  const calls: unknown[] = [];
  const control = {
    revision: "captured-role",
    running: true,
    refuseReceipt: false,
    sourcePreparation: false,
  };
  // The bridge consumes only durable identity/configuration, never provider methods.
  const source = {
    id: "agent-one",
    provider: "claude",
    cwd: "/tmp/retained-coworker",
    workspaceId: "workspace-one",
    labels: {
      "openkals.coworker.run-id": "coworker-one",
      "openkals.coworker.plugin-id": "custom-factory",
    },
    config: {
      provider: "claude",
      cwd: "/tmp/retained-coworker",
      model: "haiku",
      systemPrompt: "Keep my role and checklist.",
    },
  } satisfies QuotaRecoverySource;
  const owners = createQuotaRecoveryOwners({
    authorities: registry.issuer,
    plugins: {
      listPlugins: () => [
        { id: "custom-factory", status: control.running ? "running" : "stopped" },
      ],
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      invokePluginRpc: async (id, method, raw) => {
        expect(id).toBe("custom-factory");
        expect(method).toBe(AGENT_RECOVERY_OWNER_RPC);
        const input = AgentRecoveryOwnerRequestSchema.parse(raw);
        calls.push(input);
        if (input.operation === "prepare_source")
          return {
            kind: "ready",
            revision: control.revision,
            allowedModels: ["codex/gpt-6-luna"],
            sourcePreparationV1: true,
            sourceControl: {
              goalId: "native-goal",
              generation: 1,
              sessionId: "native-session",
              expectedRevision: 0,
              commandId: "persisted-pause",
              recoveryRevision: input.recoveryRevision,
            },
          };
        if (input.operation === "source_paused") return { kind: "recorded" };
        if (input.operation === "settle" && !control.refuseReceipt) return { kind: "recorded" };
        if (control.refuseReceipt)
          return { kind: "blocked", reason: "owner_not_checked", message: "Owner unavailable." };
        return {
          kind: "ready",
          revision: control.revision,
          allowedModels: ["codex/gpt-6-luna"],
          ...(control.sourcePreparation ? { sourcePreparationV1: true } : {}),
        };
      },
    },
  });
  return { owners, source, calls, control, registry, listeners };
}

test("a Factory station acquires its explicitly registered owner through the shared bridge", async () => {
  const f = fixture();
  const source: QuotaRecoverySource = {
    ...f.source,
    labels: {
      [AGENT_RECOVERY_OWNER_LABELS.scope]: "factory",
      [AGENT_RECOVERY_OWNER_LABELS.ownerId]: "station-command-one",
      [AGENT_RECOVERY_OWNER_LABELS.pluginId]: "custom-factory",
      "openkals.factory.id": "factory-one",
      "openkals.factory.station": "maker-one",
    },
  };
  const owner = f.owners.acquire(source, "factory-quota", "station-message")!;
  expect(owner).not.toBeNull();
  expect(await owner.inspect()).toMatchObject({ kind: "ready" });
  expect(f.calls[0]).toMatchObject({
    scope: "factory",
    ownerId: "station-command-one",
    agentId: source.id,
    sourceRequestId: "station-message",
  });
  expect(await owner.admit({ provider: "codex", model: "gpt-6-luna" }, "factory-admission")).toBe(
    true,
  );
  owner.release();
  expect(f.registry.verifier.owner(owner.authorization.authority)).toBeUndefined();
  delete source.labels[AGENT_RECOVERY_OWNER_LABELS.pluginId];
  expect(f.owners.acquire(source, "factory-quota")).toBeNull();
});

test("a managed source carries journal preparation, pause and acknowledged retirement through its owner RPC", async () => {
  const f = fixture();
  f.control.sourcePreparation = true;
  const source: QuotaRecoverySource = {
    ...f.source,
    provider: "pi",
    config: {
      ...f.source.config,
      provider: "pi",
      model: "fixture/cheap",
      providerOptions: { factorySessionGoal: { goalId: "native-goal" } },
    },
    labels: {
      [AGENT_RECOVERY_OWNER_LABELS.scope]: "factory",
      [AGENT_RECOVERY_OWNER_LABELS.ownerId]: "station-owner",
      [AGENT_RECOVERY_OWNER_LABELS.pluginId]: "custom-factory",
      "openkals.factory.id": "factory-one",
      "openkals.factory.station": "maker-one",
      "openkals.factory.generation": "1",
    },
  };
  const owner = f.owners.acquire(source, "trusted-native-quota", "failed-message")!;
  try {
    expect(await owner.inspect()).toMatchObject({ kind: "ready", sourcePreparationV1: true });
    const binding = { provider: "codex", model: "gpt-6-luna" };
    expect(await owner.admit(binding, "too-early")).toBe(false);
    const prepared = await owner.prepareSource!(binding, "native-revision");
    expect(prepared).toMatchObject({ goalId: "native-goal", recoveryRevision: "native-revision" });
    expect(await owner.admit(binding, "still-too-early")).toBe(false);
    expect(
      await owner.sourcePaused!({
        version: 1,
        goalId: "native-goal",
        generation: 1,
        sessionId: "native-session",
        objectiveDigest: "a".repeat(64),
        status: "paused",
        revision: 1,
        visibility: "branch-visible",
      }),
    ).toBe(true);
    expect(await owner.admit(binding, "target-message")).toBe(true);
    await owner.settle({ kind: "healed", agentId: source.id, binding }, false);
    expect(f.calls.at(-1)).toMatchObject({
      operation: "settle",
      outcome: "healed",
      sourceRetirement: {
        sourceStopped: true,
        sourceSessionId: "native-session",
        sourceGoalRevision: 1,
        agentId: source.id,
        targetBinding: "codex/gpt-6-luna",
        providerGeneration: 2,
        requestId: "target-message",
      },
    });
  } finally {
    owner.release();
  }
});

test("old Factory labels alone do not opt a station into generic recovery", () => {
  const f = fixture();
  expect(
    f.owners.acquire(
      {
        ...f.source,
        labels: {
          "openkals.factory.id": "factory-one",
          "openkals.factory.station": "maker-one",
        },
      },
      "factory-quota",
    ),
  ).toBeNull();
});

test("a lease binds the actual plugin, workspace and captured role; release revokes it", async () => {
  const f = fixture();
  const owner = f.owners.acquire(f.source, "failure-one");
  expect(owner).not.toBeNull();
  if (!owner) throw new Error("Missing owner lease");
  expect(f.registry.verifier.owner(owner.authorization.authority)).toBe("plugin:custom-factory");
  expect(await owner.admit({ provider: "codex", model: "gpt-6-luna" }, "uninspected")).toBe(false);
  expect((await owner.inspect()).kind).toBe("ready");
  expect(f.calls[0]).toMatchObject({
    scope: "coworker",
    ownerId: "coworker-one",
    workspaceId: "workspace-one",
    systemPromptSha256: createHash("sha256").update("Keep my role and checklist.").digest("hex"),
  });
  expect(await owner.admit({ provider: "codex", model: "gpt-6-luna" }, "request-one")).toBe(true);
  owner.release();
  expect(f.registry.verifier.owner(owner.authorization.authority)).toBeUndefined();
  expect(f.listeners.size).toBe(0);
  expect(await owner.inspect()).toMatchObject({ kind: "blocked", reason: "owner_not_checked" });
});

test("a changed owner revision or a reloaded plugin withholds late work", async () => {
  const f = fixture();
  const owner = f.owners.acquire(f.source, "failure-one")!;
  await owner.inspect();
  f.control.revision = "newer-activity";
  expect(await owner.inspect()).toMatchObject({ kind: "blocked", reason: "canceled" });
  f.listeners.forEach((listener) => listener("unrelated-plugin"));
  expect(f.registry.verifier.owner(owner.authorization.authority)).toBe("plugin:custom-factory");
  f.listeners.forEach((listener) => listener("custom-factory"));
  expect(f.registry.verifier.owner(owner.authorization.authority)).toBeUndefined();
  expect(await owner.admit({ provider: "codex", model: "gpt-6-luna" }, "request-one")).toBe(false);
  owner.release();
});

test("a missing CoWorker owner cannot acquire authority", () => {
  const f = fixture();
  f.control.running = false;
  expect(f.owners.acquire(f.source, "failure-one")).toBeNull();
  f.control.running = true;
  expect(f.owners.acquire({ ...f.source, labels: {} }, "failure-one")).toBeNull();
});

test("a refused settlement is explicit missing evidence instead of a successful receipt", async () => {
  const f = fixture();
  const owner = f.owners.acquire(f.source, "failure-one")!;
  await owner.inspect();
  await owner.admit({ provider: "codex", model: "gpt-6-luna" }, "request-one");
  f.control.refuseReceipt = true;
  await expect(
    owner.settle(
      { kind: "healed", agentId: "agent-one", binding: { provider: "codex", model: "gpt-6-luna" } },
      false,
    ),
  ).rejects.toThrow("not recorded");
  owner.release();
});
