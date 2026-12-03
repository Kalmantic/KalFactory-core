import type { Logger } from "pino";
import { z } from "zod";
import { inspectObservedProcessTrees, stopObservedProcessTree } from "../../utils/tree-kill.js";
import type { AgentStorage, RuntimeProcessCleanupStatus } from "./agent-storage.js";

const ProcessSnapshotSchema = z.object({
  pid: z.number().int().min(2),
  parentPid: z.number().int().nonnegative(),
  startedAt: z.string().min(1),
  state: z.string().min(1),
  command: z.string().min(1),
});
const ObservationSchema = z.object({
  root: ProcessSnapshotSchema,
  processes: z.array(ProcessSnapshotSchema),
});
const UNCLEAN_RUNTIME_MESSAGE =
  "Provider process cleanup is unconfirmed after an unexpected daemon exit. Recorded workers are being checked; inspect any remaining shell or external work before retrying.";
const MAX_PARALLEL_CLEANUPS = 4;

interface RecordedProcessRecoveryResult {
  checked: number;
  observedStopped: number;
  unconfirmed: number;
  invalid: number;
}

interface RecordedProcessRecoveryOptions {
  storage: AgentStorage;
  logger: Logger;
  stopProcesses?: typeof stopObservedProcessTree;
  inspectProcesses?: typeof inspectObservedProcessTrees;
}

/** Commit every fence before starting cleanup or admitting new daemon clients. */
export async function prepareRecordedProcessRecovery({
  storage,
  logger,
  stopProcesses = stopObservedProcessTree,
  inspectProcesses = inspectObservedProcessTrees,
}: RecordedProcessRecoveryOptions): Promise<{ cleanup: Promise<RecordedProcessRecoveryResult> }> {
  const jobs: Array<{ agentId: string; observation: unknown }> = [];
  const records = await storage.list();
  const closed = records.flatMap((record) => {
    const metadata = record.persistence?.metadata;
    if (record.lastStatus !== "closed" || metadata?.runtimeCleanupUnconfirmed === true) return [];
    const parsed = ObservationSchema.safeParse(metadata?.runtimeObservedProcessTree);
    return parsed.success ? [{ agentId: record.id, observation: parsed.data }] : [];
  });
  const inspected = await inspectProcesses(closed.map((record) => record.observation));
  const stoppedClosedOwners = new Set(
    closed
      .filter((_, index) => inspected[index] === "observed-stopped")
      .map((record) => record.agentId),
  );
  for (const record of records) {
    const metadata = record.persistence?.metadata;
    if (!metadata || !Object.hasOwn(metadata, "runtimeObservedProcessTree")) continue;
    if (stoppedClosedOwners.has(record.id)) continue;
    await storage.markRuntimeCleanupUnconfirmed({
      agentId: record.id,
      message: UNCLEAN_RUNTIME_MESSAGE,
    });
    const marked = await storage.get(record.id);
    if (marked?.persistence?.metadata?.runtimeCleanupUnconfirmed !== true) continue;
    jobs.push({
      agentId: record.id,
      observation: marked.persistence.metadata.runtimeObservedProcessTree,
    });
  }

  const result: RecordedProcessRecoveryResult = {
    checked: jobs.length,
    observedStopped: 0,
    unconfirmed: 0,
    invalid: 0,
  };
  const cleanupWorker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      let status: RuntimeProcessCleanupStatus;
      const parsed = ObservationSchema.safeParse(job.observation);
      if (!parsed.success) {
        status = "invalid-recording";
        logger.warn(
          { agentId: job.agentId },
          "Recorded provider process inventory is invalid; no signals sent",
        );
      } else {
        try {
          status = await stopProcesses({
            // Saved PIDs have no live ChildProcess handle. Never send an
            // uninspected direct signal through this target.
            child: { pid: parsed.data.root.pid, kill: () => false },
            observation: parsed.data,
            options: { gracefulTimeoutMs: 2_000, forceTimeoutMs: 2_000 },
          });
        } catch (error) {
          status = "cleanup-unconfirmed";
          logger.warn(
            { err: error, agentId: job.agentId },
            "Recorded provider process cleanup failed",
          );
        }
      }
      try {
        await storage.recordRuntimeProcessCleanup({ ...job, status });
        if (status === "observed-stopped") result.observedStopped++;
        else if (status === "invalid-recording") result.invalid++;
        else result.unconfirmed++;
      } catch (error) {
        result.unconfirmed++;
        logger.warn(
          { err: error, agentId: job.agentId },
          "Failed to persist recorded process cleanup result; ownership remains fenced",
        );
      }
    }
  };
  const workers = Array.from(
    { length: Math.min(jobs.length, MAX_PARALLEL_CLEANUPS) },
    cleanupWorker,
  );
  return { cleanup: Promise.all(workers).then(() => result) };
}
