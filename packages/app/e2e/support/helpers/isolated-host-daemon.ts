import { once } from "node:events";
import {
  spawn,
  execFileSync,
  execSync,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { withDisabledE2ESpeechEnv } from "./speech-env";
import {
  preparePrivateProcessInspection,
  withPrivateProcessSignalBoundary,
} from "./private-process-signal-boundary";
import { privateRuntimeSignalEnvironment } from "./private-runtime-signal-boundary";

export interface IsolatedHostDaemon {
  serverId: string;
  port: number;
  openkalsHome: string;
  getPid(): number | undefined;
  restart(beforeStart?: () => Promise<void>): Promise<void>;
  close(): Promise<void>;
}

export interface IsolatedHostDaemonOptions {
  /** Required for live model tests on this Mac; fails closed on other platforms. */
  processSignalIsolation?: boolean | "per-runtime";
  environment?: NodeJS.ProcessEnv;
  mutableRelay?: {
    enabled: boolean;
    endpoint?: string;
  };
  openkalsHome?: string;
  preserveHome?: boolean;
  publishedVersion?: string;
  /** Run the real supervisor from another runtime, such as a mounted desktop package. */
  launch?: {
    command: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
  };
}

async function getAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to acquire an isolated daemon port")));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForServer(port: number, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 20_000;
  let lastError: unknown = null;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated host daemon exited before listening (exit ${child.exitCode})`);
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1", () => {
          socket.end();
          resolve();
        });
        socket.setTimeout(1_000, () => {
          socket.destroy();
          reject(new Error(`Connection timed out to isolated daemon port ${port}`));
        });
        socket.on("error", reject);
      });
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  throw new Error(
    `Isolated host daemon did not listen on ${port}: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timeout = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, 5_000);
  try {
    await once(child, "exit");
  } finally {
    clearTimeout(timeout);
  }
}

function spawnSupervisor(
  options: IsolatedHostDaemonOptions,
  publishedPackageRoot: string | null,
  spawnOptions: SpawnOptions,
): ChildProcess {
  let launch: { command: string; args: string[] } | undefined = options.launch;
  if (!launch && publishedPackageRoot) {
    launch = { command: process.execPath, args: ["dist/scripts/supervisor-entrypoint.js"] };
  } else if (!launch && options.processSignalIsolation === "per-runtime") {
    launch = {
      command: process.execPath,
      args: ["--import", "tsx", "scripts/supervisor-entrypoint.ts", "--dev"],
    };
  } else if (!launch) {
    launch = {
      command: execSync("which tsx").toString().trim(),
      args: ["scripts/supervisor-entrypoint.ts", "--dev"],
    };
  }
  const isolated =
    options.processSignalIsolation === true ? withPrivateProcessSignalBoundary(launch) : launch;
  return spawn(isolated.command, isolated.args, spawnOptions);
}

export async function startIsolatedHostDaemon(
  serverId: string,
  options: IsolatedHostDaemonOptions = {},
): Promise<IsolatedHostDaemon> {
  if (options.launch && options.publishedVersion) {
    throw new Error("Choose either a custom supervisor launch or a published server version");
  }
  const primaryPort = Number(process.env.E2E_DAEMON_PORT ?? 0);
  let port = await getAvailablePort();
  while (port === 6767 || port === primaryPort) port = await getAvailablePort();

  const metroPort = process.env.E2E_METRO_PORT;
  if (!metroPort) throw new Error("E2E_METRO_PORT is required to start an isolated host daemon");

  const openkalsHome =
    options.openkalsHome ?? (await mkdtemp(path.join(tmpdir(), "openkals-e2e-secondary-host-")));
  let publishedPackageRoot: string | null = null;
  if (options.publishedVersion) {
    publishedPackageRoot = await mkdtemp(path.join(tmpdir(), "openkals-e2e-published-server-"));
    await writeFile(
      path.join(publishedPackageRoot, "package.json"),
      `${JSON.stringify({ private: true })}\n`,
    );
    const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
    try {
      execFileSync(
        npmCommand,
        [
          "install",
          "--no-audit",
          "--no-fund",
          "--no-package-lock",
          `@openkals/server@${options.publishedVersion}`,
        ],
        { cwd: publishedPackageRoot, stdio: "ignore" },
      );
    } catch (error) {
      await rm(publishedPackageRoot, { recursive: true, force: true });
      throw error;
    }
  }
  if (options.mutableRelay) {
    const endpoint =
      options.mutableRelay.endpoint ??
      (process.env.E2E_RELAY_PORT ? `127.0.0.1:${process.env.E2E_RELAY_PORT}` : "127.0.0.1:9");
    await writeFile(
      path.join(openkalsHome, "config.json"),
      `${JSON.stringify({
        version: 1,
        daemon: {
          relay: {
            enabled: options.mutableRelay.enabled,
            endpoint,
            publicEndpoint: endpoint,
            useTls: false,
            publicUseTls: false,
          },
        },
      })}\n`,
    );
  }
  const serverDir = publishedPackageRoot
    ? path.join(publishedPackageRoot, "node_modules", "@openkals", "server")
    : path.resolve(__dirname, "../../../../server");
  const processInspectionBin = options.processSignalIsolation
    ? await preparePrivateProcessInspection(openkalsHome)
    : null;
  const cleanupProcessInspection = async (): Promise<void> => {
    if (processInspectionBin) await rm(processInspectionBin, { recursive: true, force: true });
  };
  const spawnDaemon = async (): Promise<ChildProcess> => {
    const spawnOptions: SpawnOptions = {
      cwd: options.launch?.cwd ?? serverDir,
      env: withDisabledE2ESpeechEnv({
        ...process.env,
        ...options.environment,
        ...options.launch?.env,
        OPENKALS_HOME: openkalsHome,
        OPENKALS_SERVER_ID: serverId,
        OPENKALS_LISTEN: `127.0.0.1:${port}`,
        OPENKALS_CORS_ORIGINS: `http://localhost:${metroPort}`,
        OPENKALS_RELAY_ENABLED: options.mutableRelay ? undefined : "0",
        OPENKALS_NODE_ENV: options.launch?.env.OPENKALS_NODE_ENV ?? "development",
        NODE_ENV: options.launch?.env.NODE_ENV ?? "development",
      }),
      stdio: ["ignore", "ignore", "pipe"],
      detached: false,
    };
    if (processInspectionBin && spawnOptions.env)
      spawnOptions.env.PATH = `${processInspectionBin}${path.delimiter}${spawnOptions.env.PATH ?? ""}`;
    if (options.processSignalIsolation === "per-runtime" && spawnOptions.env) {
      spawnOptions.env = privateRuntimeSignalEnvironment(spawnOptions.env, [
        path.join(serverDir, "src/server/daemon-worker.ts"),
        path.join(serverDir, "src/server/plugins/plugin-process.ts"),
        path.join(serverDir, "dist/server/server/daemon-worker.js"),
        path.join(serverDir, "dist/server/server/plugins/plugin-process.js"),
      ]);
    }
    const child = spawnSupervisor(options, publishedPackageRoot, spawnOptions);

    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      stderr = stderr.split("\n").slice(-40).join("\n");
    });

    try {
      await waitForServer(port, child);
      return child;
    } catch (error) {
      await stopProcess(child);
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nDaemon stderr:\n${stderr}`,
        { cause: error },
      );
    }
  };

  let child: ChildProcess;
  try {
    child = await spawnDaemon();
  } catch (error) {
    await cleanupProcessInspection();
    if (!options.preserveHome) {
      await rm(openkalsHome, { recursive: true, force: true });
    }
    if (publishedPackageRoot) {
      await rm(publishedPackageRoot, { recursive: true, force: true });
    }
    throw error;
  }
  let closed = false;

  return {
    serverId,
    port,
    openkalsHome,
    getPid: () => child.pid,
    restart: async (beforeStart) => {
      if (closed) throw new Error(`Cannot restart closed isolated daemon ${serverId}`);
      await stopProcess(child);
      await beforeStart?.();
      child = await spawnDaemon();
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await stopProcess(child);
      await cleanupProcessInspection();
      if (!options.preserveHome) {
        await rm(openkalsHome, { recursive: true, force: true });
      }
      if (publishedPackageRoot) {
        await rm(publishedPackageRoot, { recursive: true, force: true });
      }
    },
  };
}
