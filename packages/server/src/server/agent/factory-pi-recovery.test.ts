import { createHash } from "node:crypto";
import { chmod, link, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentStorage, type StoredAgentRecord } from "./agent-storage.js";
import { FactoryPiReservations } from "./factory-pi-reservations.js";
import { readClosedFactoryPiSession } from "./factory-pi-recovery.js";
import { AgentManager } from "./agent-manager.js";
import { createFactoryWorkAuthorityRegistry } from "./factory-work-authority.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { parsePiFactorySessionGoal } from "./providers/pi/factory-goal.js";

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "openkals-pi-recovery-record-")));
  const storagePath = path.join(root, "agents");
  const storage = new AgentStorage(storagePath, createTestLogger());
  const objective = "Retain the selected model and session";
  const goal = {
    version: 1,
    scope: "station",
    factoryId: "factory-1",
    stationId: "station-1",
    goalId: "goal-1",
    generation: 2,
    objective,
    objectiveDigest: createHash("sha256").update(objective).digest("hex"),
  };
  const { reservation } = await new FactoryPiReservations(root).reserve({
    owner: "plugin:software-factory",
    attemptId: "attempt-1",
    agentId: "agent-1",
    cwd: root,
    workspaceId: "workspace-1",
    model: "fixture/cheap",
    scope: "station",
    goalId: goal.goalId,
    generation: goal.generation,
    objectiveDigest: goal.objectiveDigest,
    factoryId: goal.factoryId,
    stationId: goal.stationId,
    intakeId: null,
  });
  const file = path.join(reservation.sessionDir, "session.jsonl");
  await writeFile(file, JSON.stringify({ type: "session", id: reservation.sessionId }) + "\n");
  const record: StoredAgentRecord = {
    id: reservation.agentId,
    provider: "pi",
    cwd: root,
    workspaceId: "workspace-1",
    createdAt: "2026-11-17T00:00:00.000Z",
    updatedAt: "2026-11-17T00:01:00.000Z",
    lastStatus: "closed",
    labels: {
      "openkals.factory.id": goal.factoryId,
      "openkals.factory.station": goal.stationId,
      "openkals.factory.generation": "2",
    },
    config: {
      model: "fixture/cheap",
      providerOptions: {
        factorySessionGoal: goal,
        factoryGoalOwner: reservation.owner,
        factorySessionAttempt: { version: 1, attemptId: reservation.attemptId },
      },
    },
    persistence: {
      provider: "pi",
      sessionId: reservation.sessionId,
      nativeHandle: file,
      metadata: {
        cwd: root,
        model: "fixture/cheap",
        factorySessionGoal: goal,
        factoryGoalOwner: reservation.owner,
        runtimeIdleCloseVerified: true,
      },
    },
  };
  await storage.upsert(record);
  return {
    root,
    storagePath,
    storage,
    record,
    reservation,
    file,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

test("a closed reserved session retains its original identity and consumes its receipt exactly once", async () => {
  const f = await fixture();
  try {
    const ready = await readClosedFactoryPiSession(f.storage, f.reservation);
    expect(ready.record).toEqual(f.record);
    expect(ready.handle.sessionId).toBe(f.reservation.sessionId);
    expect(ready.handle.nativeHandle).toBe(f.file);
    expect(ready.handle.metadata?.runtimeIdleCloseVerified).toBeUndefined();
    const claims = await Promise.all([
      f.storage.claimFactoryPiResume(ready.record),
      f.storage.claimFactoryPiResume(ready.record),
    ]);
    expect(claims).toEqual([true, false]);
    const saved = await new AgentStorage(f.storagePath, createTestLogger()).get(f.record.id);
    expect(saved?.lastStatus).toBe("initializing");
    expect(saved?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    expect(saved?.persistence?.metadata?.runtimeIdleCloseVerified).toBeUndefined();
    await expect(readClosedFactoryPiSession(f.storage, f.reservation)).rejects.toThrow(
      /not recorded/,
    );
  } finally {
    await f.cleanup();
  }
});

test.each(["governor", "intake"] as const)(
  "%s recovery validates its own goal scope and labels",
  async (scope) => {
    const f = await fixture();
    try {
      const previous = parsePiFactorySessionGoal(
        f.record.config!.providerOptions!.factorySessionGoal,
      );
      const goal = parsePiFactorySessionGoal({
        version: 1,
        scope,
        goalId: previous.goalId,
        generation: previous.generation,
        objective: previous.objective,
        objectiveDigest: previous.objectiveDigest,
        ...(scope === "intake" ? { intakeId: "intake-1" } : { factoryId: "factory-1" }),
      });
      const reservation = {
        ...f.reservation,
        scope,
        stationId: null,
        factoryId: scope === "intake" ? null : "factory-1",
        intakeId: scope === "intake" ? "intake-1" : null,
      };
      const record = structuredClone(f.record);
      record.config!.providerOptions!.factorySessionGoal = goal;
      record.persistence!.metadata!.factorySessionGoal = goal;
      record.labels =
        scope === "intake"
          ? { "openkals.factory.intake-id": "intake-1" }
          : { "openkals.factory.id": "factory-1", "openkals.factory.role": "governor" };
      await f.storage.upsert(record);
      expect(
        (await readClosedFactoryPiSession(f.storage, reservation)).handle.metadata
          ?.factorySessionGoal,
      ).toEqual(goal);
      await f.storage.upsert({ ...record, labels: {} });
      await expect(readClosedFactoryPiSession(f.storage, reservation)).rejects.toThrow(/labels/);
    } finally {
      await f.cleanup();
    }
  },
);

const invalidRecords: Array<{ name: string; change: (record: StoredAgentRecord) => void }> = [
  {
    name: "missing shutdown evidence",
    change: (r) => {
      delete r.persistence!.metadata!.runtimeIdleCloseVerified;
    },
  },
  {
    name: "unclosed runtime",
    change: (r) => {
      r.lastStatus = "running";
    },
  },
  {
    name: "uncertain workers",
    change: (r) => {
      r.persistence!.metadata!.runtimeCleanupUnconfirmed = true;
    },
  },
  {
    name: "archived agent",
    change: (r) => {
      r.archivedAt = r.updatedAt;
    },
  },
  {
    name: "changed model",
    change: (r) => {
      r.config!.model = "fixture/another-cheap-model";
    },
  },
  {
    name: "changed native session",
    change: (r) => {
      r.persistence!.sessionId = "other-session";
    },
  },
  {
    name: "changed workspace",
    change: (r) => {
      r.workspaceId = "other-workspace";
    },
  },
  {
    name: "changed owner",
    change: (r) => {
      r.config!.providerOptions!.factoryGoalOwner = "plugin:other";
    },
  },
  {
    name: "changed attempt",
    change: (r) => {
      r.config!.providerOptions!.factorySessionAttempt = { version: 1, attemptId: "other-attempt" };
    },
  },
  {
    name: "changed station labels",
    change: (r) => {
      r.labels["openkals.factory.station"] = "other-station";
    },
  },
  {
    name: "changed goal metadata",
    change: (r) => {
      r.persistence!.metadata!.factorySessionGoal = {};
    },
  },
];
test.each(invalidRecords)("$name withholds automatic recovery", async ({ change }) => {
  const f = await fixture();
  try {
    const changed = structuredClone(f.record);
    change(changed);
    await f.storage.upsert(changed);
    await expect(readClosedFactoryPiSession(f.storage, f.reservation)).rejects.toThrow(
      /PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN/,
    );
    expect(await f.storage.get(f.record.id)).toEqual(changed);
  } finally {
    await f.cleanup();
  }
});

test.each(["symlink", "hardlink"] as const)(
  "a %s native session is withheld before claim",
  async (kind) => {
    const f = await fixture();
    try {
      const outside = path.join(f.root, "outside.jsonl");
      await writeFile(outside, "{}\n");
      await rm(f.file);
      if (kind === "symlink") await symlink(outside, f.file);
      else await link(outside, f.file);
      await expect(readClosedFactoryPiSession(f.storage, f.reservation)).rejects.toThrow(
        /file identity/,
      );
      expect(
        (await f.storage.get(f.record.id))?.persistence?.metadata?.runtimeIdleCloseVerified,
      ).toBe(true);
    } finally {
      await f.cleanup();
    }
  },
);

test("a queued archive invalidates the claim without overwriting the newer record", async () => {
  const f = await fixture();
  try {
    const ready = await readClosedFactoryPiSession(f.storage, f.reservation);
    const archived = { ...f.record, archivedAt: "2026-11-17T00:02:00.000Z" };
    const archive = f.storage.upsert(archived);
    const claim = f.storage.claimFactoryPiResume(ready.record);
    await archive;
    expect(await claim).toBe(false);
    expect(await f.storage.get(f.record.id)).toEqual(archived);
  } finally {
    await f.cleanup();
  }
});

test("missing native evidence stays explicit and does not consume the receipt", async () => {
  const f = await fixture();
  try {
    await rm(f.file);
    await expect(readClosedFactoryPiSession(f.storage, f.reservation)).rejects.toThrow(
      /PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN.*missing/,
    );
    expect(
      (await f.storage.get(f.record.id))?.persistence?.metadata?.runtimeIdleCloseVerified,
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});

test.skipIf(process.platform === "win32")(
  "a failed durable claim leaves no permission to spawn",
  async () => {
    const f = await fixture();
    const directories = await readdir(f.storagePath);
    expect(directories).toHaveLength(1);
    const recordDirectory = path.join(f.storagePath, directories[0]!);
    try {
      const ready = await readClosedFactoryPiSession(f.storage, f.reservation);
      await chmod(recordDirectory, 0o500);
      await expect(f.storage.claimFactoryPiResume(ready.record)).rejects.toThrow(/EACCES|EPERM/);
      expect(await f.storage.get(f.record.id)).toEqual(f.record);
      await chmod(recordDirectory, 0o700);
      expect(await f.storage.claimFactoryPiResume(ready.record)).toBe(true);
    } finally {
      await chmod(recordDirectory, 0o700);
      await f.cleanup();
    }
  },
);

test("an interrupted provider resume cannot reuse its consumed receipt after manager restart", async () => {
  const f = await fixture();
  const authorities = createFactoryWorkAuthorityRegistry();
  const owner = authorities.issuer.issue(f.reservation.owner);
  const client = createTestAgentClients().claude!;
  client.supportsFactorySessionGoals = async () => true;
  client.resumeSession = vi.fn(async () => {
    const pending = await new AgentStorage(f.storagePath, createTestLogger()).get(f.record.id);
    expect(pending?.lastStatus).toBe("initializing");
    expect(pending?.persistence?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
    expect(pending?.persistence?.metadata?.runtimeIdleCloseVerified).toBeUndefined();
    throw new Error("Controlled interruption after durable claim");
  });
  const manager = () =>
    new AgentManager({
      clients: { pi: client },
      registry: f.storage,
      logger: createTestLogger(),
      factoryWorkAuthorityVerifier: authorities.verifier,
      factoryPiReservations: new FactoryPiReservations(f.root),
      providerDefinitions: { pi: { enabled: true, validateOptions: (options) => options } },
    });
  try {
    await expect(manager().getFactorySessionGoal(f.record.id, owner.authority)).rejects.toThrow(
      /Controlled interruption/,
    );
    await expect(manager().getFactorySessionGoal(f.record.id, owner.authority)).rejects.toThrow(
      /not recorded/,
    );
    expect(client.resumeSession).toHaveBeenCalledOnce();
  } finally {
    await f.cleanup();
  }
});

test.each([
  { action: "revoke", error: /revoked/ },
  { action: "archive", error: /receipt changed/ },
  { action: "disable", error: /disabled/ },
] as const)(
  "$action during preflight prevents recovery before provider resume",
  async ({ action, error }) => {
    const f = await fixture();
    const authorities = createFactoryWorkAuthorityRegistry();
    const owner = authorities.issuer.issue(f.reservation.owner);
    const client = createTestAgentClients().claude!;
    client.resumeSession = vi.fn(async () => {
      throw new Error("Provider must not be resumed");
    });
    const manager = new AgentManager({
      clients: { pi: client },
      registry: f.storage,
      logger: createTestLogger(),
      factoryWorkAuthorityVerifier: authorities.verifier,
      factoryPiReservations: new FactoryPiReservations(f.root),
      providerDefinitions: { pi: { enabled: true, validateOptions: (options) => options } },
    });
    client.supportsFactorySessionGoals = async () => {
      if (action === "revoke") owner.revoke();
      if (action === "archive")
        await f.storage.upsert({ ...f.record, archivedAt: f.record.updatedAt });
      if (action === "disable")
        manager.updateProviderRegistry({
          clients: { pi: client },
          providerDefinitions: { pi: { enabled: false } },
        });
      return true;
    };
    try {
      await expect(manager.getFactorySessionGoal(f.record.id, owner.authority)).rejects.toThrow(
        error,
      );
      expect(client.resumeSession).not.toHaveBeenCalled();
      expect(
        (await f.storage.get(f.record.id))?.persistence?.metadata?.runtimeIdleCloseVerified,
      ).toBe(true);
    } finally {
      await f.cleanup();
    }
  },
);

test("a provider that restores another model is stopped before registration or work", async () => {
  const f = await fixture();
  const authorities = createFactoryWorkAuthorityRegistry();
  const owner = authorities.issuer.issue(f.reservation.owner);
  const client = createTestAgentClients().claude!;
  client.supportsFactorySessionGoals = async () => true;
  const resume = client.resumeSession.bind(client);
  const cleanup = vi.fn(async () => {
    throw new Error("[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] Controlled failed setup cleanup");
  });
  client.resumeSession = async (...args) => {
    const session = await resume(...args);
    const read = session.getRuntimeInfo.bind(session);
    session.getRuntimeInfo = async () => ({
      ...(await read()),
      model: "fixture/another-cheap-model",
    });
    session.failFactoryGoalSetup = cleanup;
    return session;
  };
  const manager = new AgentManager({
    clients: { pi: client },
    registry: f.storage,
    logger: createTestLogger(),
    factoryWorkAuthorityVerifier: authorities.verifier,
    factoryPiReservations: new FactoryPiReservations(f.root),
    providerDefinitions: { pi: { enabled: true, validateOptions: (options) => options } },
  });
  try {
    await expect(manager.getFactorySessionGoal(f.record.id, owner.authority)).rejects.toThrow(
      /reserved model.*PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED/,
    );
    expect(cleanup).toHaveBeenCalledOnce();
    expect(manager.getAgent(f.record.id)).toBeNull();
    expect(
      (await f.storage.get(f.record.id))?.persistence?.metadata?.runtimeCleanupUnconfirmed,
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});
