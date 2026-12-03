import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";

import type {
  ManagedProcessRecord,
  ManagedProcessRecordInput,
  ManagedProcessRegistry,
  ManagedProcessReapResult,
} from "./managed-processes/managed-processes.js";
import { createManagedProcessRegistry } from "./managed-processes/managed-processes.js";
import { createopenKalsDaemon, type openKalsDaemonConfig } from "./bootstrap.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";

let tempRoot: string | null = null;
let staticDir: string | null = null;

afterEach(async () => {
  await Promise.all([
    tempRoot ? rm(tempRoot, { recursive: true, force: true }) : Promise.resolve(),
    staticDir ? rm(staticDir, { recursive: true, force: true }) : Promise.resolve(),
  ]);
  tempRoot = null;
  staticDir = null;
});

describe("daemon managed process bootstrap", () => {
  test("retains unconfirmed helper ownership across real private-daemon restarts", async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), "openkals-managed-bootstrap-"));
    staticDir = await mkdtemp(path.join(os.tmpdir(), "openkals-static-"));
    const openkalsHome = path.join(tempRoot, ".openkals");
    const logger = pino({ level: "silent" });
    let ownerPresent = true;
    const attemptedPids: number[] = [];
    const registryOptions = {
      openkalsHome,
      logger,
      processTable: {
        async inspect(pid: number) {
          return ownerPresent
            ? {
                status: "alive" as const,
                snapshot: {
                  pid,
                  commandLine: "node controlled-helper.cjs",
                  startedAt: "original-start",
                },
              }
            : { status: "not-found" as const };
        },
      },
      terminateProcess: async (target: { pid?: number }) => {
        attemptedPids.push(target.pid!);
        ownerPresent = false;
        return "kill-timeout" as const;
      },
    };
    const registry = createManagedProcessRegistry(registryOptions);
    const waitForFirstReconciliation = trackReconciliation(registry);
    const record = await registry.record({
      owner: { provider: "opencode", kind: "helper-server" },
      pid: 2_000_001,
      command: "node",
      args: ["controlled-helper.cjs"],
    });
    const config: openKalsDaemonConfig = {
      listen: "127.0.0.1:0",
      openkalsHome,
      corsAllowedOrigins: [],
      hostnames: true,
      mcpEnabled: false,
      staticDir,
      mcpDebug: false,
      agentClients: createTestAgentClients(),
      agentStoragePath: path.join(openkalsHome, "agents"),
      relayEnabled: false,
      appBaseUrl: "https://app.openkals.sh",
      managedProcesses: registry,
    };
    const firstDaemon = await createopenKalsDaemon(config, logger);
    try {
      await waitForFirstReconciliation();
      expect(await registry.list()).toEqual([{ ...record, cleanup: { status: "unconfirmed" } }]);
    } finally {
      await firstDaemon.stop();
    }
    const restartedRegistry = createManagedProcessRegistry(registryOptions);
    const waitForSecondReconciliation = trackReconciliation(restartedRegistry);
    const secondDaemon = await createopenKalsDaemon(
      { ...config, managedProcesses: restartedRegistry },
      logger,
    );
    try {
      await waitForSecondReconciliation();
      expect(await restartedRegistry.list()).toEqual([
        { ...record, cleanup: { status: "unconfirmed" } },
      ]);
      expect(attemptedPids).toEqual([2_000_001]);
    } finally {
      await secondDaemon.stop();
    }
  });

  test("reaps stale helper process records during daemon bootstrap", async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), "openkals-managed-bootstrap-"));
    staticDir = await mkdtemp(path.join(os.tmpdir(), "openkals-static-"));
    const openkalsHome = path.join(tempRoot, ".openkals");
    const managedProcesses = new FakeManagedProcesses();
    const daemon = await createopenKalsDaemon(
      {
        listen: "127.0.0.1:0",
        openkalsHome,
        corsAllowedOrigins: [],
        hostnames: true,
        mcpEnabled: false,
        staticDir,
        mcpDebug: false,
        agentClients: createTestAgentClients(),
        agentStoragePath: path.join(openkalsHome, "agents"),
        relayEnabled: false,
        appBaseUrl: "https://app.openkals.sh",
        managedProcesses,
      } as openKalsDaemonConfig,
      pino({ level: "silent" }),
    );

    try {
      expect(managedProcesses.reapCount).toBe(1);
    } finally {
      await daemon.stop().catch(() => undefined);
    }
  });
});

function trackReconciliation(registry: ManagedProcessRegistry) {
  const reap = registry.reapStale.bind(registry);
  let pending: Promise<ManagedProcessReapResult> | undefined;
  registry.reapStale = () => {
    pending = reap();
    return pending;
  };
  return async () => {
    if (!pending) throw new Error("Bootstrap did not start helper reconciliation");
    return await pending;
  };
}

class FakeManagedProcesses implements ManagedProcessRegistry {
  reapCount = 0;

  async beginCleanup(): Promise<"started" | "unconfirmed"> {
    return "started";
  }

  async record(input: ManagedProcessRecordInput): Promise<ManagedProcessRecord> {
    return {
      id: "unused",
      ...input,
      metadata: input.metadata ?? {},
      identity: { commandLine: null, startedAt: null },
      createdAt: "unused",
    };
  }

  async remove(): Promise<void> {}

  async list(): Promise<ManagedProcessRecord[]> {
    return [];
  }

  async reapStale(): Promise<ManagedProcessReapResult> {
    this.reapCount += 1;
    return {
      checked: 1,
      dead: 0,
      mismatched: 0,
      removed: 1,
      terminated: 1,
      errors: [],
    };
  }
}
