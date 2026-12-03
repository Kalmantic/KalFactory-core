import { lstat, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { AgentPersistenceHandle } from "./agent-sdk-types.js";
import type { AgentStorage, StoredAgentRecord } from "./agent-storage.js";
import type { FactoryPiReservation } from "./factory-pi-reservations.js";
import type { PiFactorySessionGoal } from "./providers/pi/options.js";
import { parsePiFactorySessionGoal } from "./providers/pi/factory-goal.js";

export function uncertainFactoryPiRecovery(message: string): Error {
  return new Error(`[PI_FACTORY_GOAL_ATTEMPT_UNCERTAIN] ${message}`);
}

export function withFactoryPiIdleCloseReceipt(
  handle: AgentPersistenceHandle,
  verified: boolean,
): AgentPersistenceHandle {
  if (handle.provider !== "pi" || handle.metadata?.factorySessionGoal === undefined) return handle;
  const { runtimeIdleCloseVerified: _oldReceipt, ...metadata } = handle.metadata;
  return {
    ...handle,
    metadata: {
      ...metadata,
      ...(verified && metadata.runtimeCleanupUnconfirmed !== true
        ? { runtimeIdleCloseVerified: true }
        : {}),
    },
  };
}

function verifyGoalIdentity(
  record: StoredAgentRecord,
  reservation: FactoryPiReservation,
  goal: PiFactorySessionGoal,
): void {
  const actual = {
    scope: goal.scope,
    goalId: goal.goalId,
    generation: goal.generation,
    objectiveDigest: goal.objectiveDigest,
    factoryId: goal.scope === "intake" ? null : goal.factoryId,
    stationId: goal.scope === "station" ? goal.stationId : null,
    intakeId: goal.scope === "intake" ? goal.intakeId : null,
  };
  const expected = {
    scope: reservation.scope,
    goalId: reservation.goalId,
    generation: reservation.generation,
    objectiveDigest: reservation.objectiveDigest,
    factoryId: reservation.factoryId,
    stationId: reservation.stationId,
    intakeId: reservation.intakeId,
  };
  if (!isDeepStrictEqual(actual, expected))
    throw uncertainFactoryPiRecovery("The saved goal does not match its reservation.");
  const labels = record.labels;
  const matches =
    goal.scope === "intake"
      ? labels["openkals.factory.intake-id"] === goal.intakeId
      : labels["openkals.factory.id"] === goal.factoryId;
  const stationMatches =
    goal.scope !== "station" ||
    (labels["openkals.factory.station"] === goal.stationId &&
      labels["openkals.factory.generation"] === String(goal.generation));
  const governorMatches =
    goal.scope !== "governor" || labels["openkals.factory.role"] === "governor";
  if (!matches || !stationMatches || !governorMatches)
    throw uncertainFactoryPiRecovery("The saved station labels do not match its goal.");
}

function verifyStoredIdentity(record: StoredAgentRecord, reservation: FactoryPiReservation): void {
  const saved = record.persistence!;
  const options = record.config?.providerOptions;
  let goal: PiFactorySessionGoal;
  try {
    goal = parsePiFactorySessionGoal(options?.factorySessionGoal);
  } catch {
    throw uncertainFactoryPiRecovery("The saved Factory goal is invalid.");
  }
  const actual = {
    provider: record.provider,
    handleProvider: saved.provider,
    sessionId: saved.sessionId,
    owner: options?.factoryGoalOwner,
    handleOwner: saved.metadata?.factoryGoalOwner,
    attempt: options?.factorySessionAttempt,
    goal: saved.metadata?.factorySessionGoal,
    model: record.config?.model ?? null,
    handleModel: saved.metadata?.model ?? null,
    workspaceId: record.workspaceId ?? null,
  };
  const expected = {
    provider: "pi",
    handleProvider: "pi",
    sessionId: reservation.sessionId,
    owner: reservation.owner,
    handleOwner: reservation.owner,
    attempt: { version: 1, attemptId: reservation.attemptId },
    goal,
    model: reservation.model,
    handleModel: reservation.model,
    workspaceId: reservation.workspaceId,
  };
  if (!isDeepStrictEqual(actual, expected))
    throw uncertainFactoryPiRecovery("The saved agent does not match its Factory reservation.");
  verifyGoalIdentity(record, reservation, goal);
}

/** Only the host's own durable close result authorizes this recovery. */
export async function readClosedFactoryPiSession(
  storage: AgentStorage,
  reservation: FactoryPiReservation,
): Promise<{ record: StoredAgentRecord; handle: AgentPersistenceHandle }> {
  const record = structuredClone(await storage.get(reservation.agentId));
  if (
    !record ||
    record.lastStatus !== "closed" ||
    record.archivedAt ||
    record.persistence?.metadata?.runtimeIdleCloseVerified !== true ||
    record.persistence.metadata.runtimeCleanupUnconfirmed === true
  ) {
    throw uncertainFactoryPiRecovery(
      "A confirmed idle shutdown was not recorded; automatic resume is withheld.",
    );
  }
  verifyStoredIdentity(record, reservation);
  const saved = record.persistence;
  const native = saved.nativeHandle;
  if (typeof native !== "string" || dirname(resolve(native)) !== reservation.sessionDir) {
    throw uncertainFactoryPiRecovery(
      "The saved workspace or native session does not match its reservation.",
    );
  }
  await verifyNativeIdentity(record, reservation, native);
  const { runtimeIdleCloseVerified: _receipt, ...metadata } = saved.metadata!;
  return { record, handle: { ...saved, metadata } };
}

async function verifyNativeIdentity(
  record: StoredAgentRecord,
  reservation: FactoryPiReservation,
  native: string,
): Promise<void> {
  try {
    const file = await lstat(native);
    if (
      !file.isFile() ||
      file.isSymbolicLink() ||
      file.nlink !== 1 ||
      (await realpath(native)) !== resolve(native) ||
      (await realpath(record.cwd)) !== reservation.cwd
    )
      throw new Error("Recorded file or workspace identity changed");
  } catch {
    throw uncertainFactoryPiRecovery(
      "The native session is missing or its file identity could not be verified.",
    );
  }
}
