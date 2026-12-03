import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";

import { PiCliRuntime, PiFactoryGoalPreSpawnError } from "./cli-runtime.js";
import type { PiRuntimeLaunch, PiStartSessionInput } from "./runtime.js";

const scratchDirs: string[] = [];

function fixture(version = "1.4.0") {
  const cwd = mkdtempSync(path.join(tmpdir(), "factory-pi-version-"));
  scratchDirs.push(cwd);
  const executable = path.join(cwd, "pi");
  writeFileSync(executable, "test executable\n");
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: vi.fn(() => {
      queueMicrotask(() => child.emit("exit", null, "SIGTERM"));
      return true;
    }),
  }) as unknown as ChildProcessWithoutNullStreams;
  const launches: PiRuntimeLaunch[] = [];
  const resolveFactoryPi = vi.fn(async () => executable);
  const readFactoryPiVersion = vi.fn(async () => version);
  const options = {
    logger: pino({ level: "silent" }),
    command: ["pi"] as [string],
    resolveFactoryPi,
    readFactoryPiVersion,
    spawnProcess: (launch: PiRuntimeLaunch) => {
      launches.push(launch);
      return child;
    },
  };
  const input: PiStartSessionInput = {
    cwd,
    noExtensionDiscovery: true,
    noMcp: true,
    requireFactoryGoalTaskMessages: true,
  };
  return {
    cwd,
    executable,
    child,
    launches,
    options,
    input,
    resolveFactoryPi,
    readFactoryPiVersion,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const cwd of scratchDirs.splice(0)) rmSync(cwd, { recursive: true, force: true });
});

test.skipIf(process.platform === "win32")(
  "the version subprocess receives offline isolated Pi state and no inherited secrets",
  async () => {
    const f = fixture();
    const envFile = `${f.executable}.env`;
    writeFileSync(
      f.executable,
      [
        "#!/bin/sh",
        'printf "%s\\n%s\\n%s\\n%s\\n" "$PI_OFFLINE" "$PI_TELEMETRY" "$PI_CODING_AGENT_DIR" "${OPENAI_API_KEY-unset}" > "$0.env"',
        'printf "1.4.0\\n"',
      ].join("\n") + "\n",
    );
    chmodSync(f.executable, 0o700);
    vi.stubEnv("OPENAI_API_KEY", "sensitive-value-never-print");
    const runtime = new PiCliRuntime({
      logger: pino({ level: "silent" }),
      command: ["pi"],
      resolveFactoryPi: async () => f.executable,
    });
    expect(await runtime.supportsFactoryGoalTaskMessages()).toBe(true);
    const [offline, telemetry, agentDir, key] = readFileSync(envFile, "utf8").trim().split("\n");
    expect(offline).toBe("1");
    expect(telemetry).toBe("0");
    expect(agentDir).toContain("openkals-pi-version-");
    expect(key).toBe("unset");
    expect(existsSync(agentDir!)).toBe(false);
  },
);

test.each(["1.4.0", "1.5.2"])(
  "verified Pi %s is pinned to the same executable for isolated goal startup",
  async (version) => {
    const f = fixture(version);
    const runtime = new PiCliRuntime(f.options);
    expect(await runtime.supportsFactoryGoalTaskMessages()).toBe(true);
    const session = await runtime.startSession(f.input);
    expect(f.readFactoryPiVersion).toHaveBeenCalledExactlyOnceWith(f.executable);
    expect(f.launches[0]?.argv).toEqual([
      f.executable,
      "--mode",
      "rpc",
      "--no-extensions",
      "--no-mcp",
    ]);
    await session.close();
  },
);

test("revoked Factory creation authority is rejected before the Pi process is spawned", async () => {
  const f = fixture();
  const runtime = new PiCliRuntime(f.options);
  expect(await runtime.supportsFactoryGoalTaskMessages()).toBe(true);
  await expect(
    runtime.startSession({
      ...f.input,
      factoryCreationAdmission: () => {
        throw new Error("revoked");
      },
    }),
  ).rejects.toBeInstanceOf(PiFactoryGoalPreSpawnError);
  expect(f.launches).toHaveLength(0);
});

test.each(["0.86.1", "1.4.1", "1.5.0", "1.5.1", "1.5.3", "pi 1.4.0", ""])(
  "an unverified Pi version %j cannot start structured goals",
  async (version) => {
    const f = fixture(version);
    const runtime = new PiCliRuntime(f.options);
    expect(await runtime.supportsFactoryGoalTaskMessages()).toBe(false);
    await expect(runtime.startSession(f.input)).rejects.toThrow("verified default Pi");
    expect(f.launches).toHaveLength(0);
  },
);

test("a configured custom command is not probed or used for Factory goals", async () => {
  const f = fixture();
  const runtime = new PiCliRuntime({
    ...f.options,
    runtimeSettings: { command: { mode: "replace", argv: ["custom-wrapper"] } },
  });
  expect(await runtime.supportsFactoryGoalTaskMessages()).toBe(false);
  expect(f.resolveFactoryPi).not.toHaveBeenCalled();
  expect(f.readFactoryPiVersion).not.toHaveBeenCalled();
  await expect(runtime.startSession(f.input)).rejects.toThrow("verified default Pi");
  expect(f.launches).toHaveLength(0);
});

test("PATH overrides and incomplete isolation cannot bypass the version gate", async () => {
  const f = fixture();
  const runtime = new PiCliRuntime(f.options);
  expect(await runtime.supportsFactoryGoalTaskMessages()).toBe(true);
  await expect(runtime.startSession({ ...f.input, env: { PATH: "/tmp/other" } })).rejects.toThrow(
    "verified default Pi",
  );
  await expect(runtime.startSession({ ...f.input, noMcp: false })).rejects.toThrow(
    "verified default Pi",
  );
  await expect(runtime.startSession({ ...f.input, noExtensionDiscovery: false })).rejects.toThrow(
    "verified default Pi",
  );
  expect(f.launches).toHaveLength(0);
});

test("a changed executable fails closed after successful preflight", async () => {
  const f = fixture();
  const runtime = new PiCliRuntime(f.options);
  expect(await runtime.supportsFactoryGoalTaskMessages()).toBe(true);
  writeFileSync(f.executable, "changed executable with a different size\n");
  await expect(runtime.startSession(f.input)).rejects.toBeInstanceOf(PiFactoryGoalPreSpawnError);
  expect(f.launches).toHaveLength(0);
});

test("parallel compatibility checks share verification and still reject executable replacement", async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  f.readFactoryPiVersion.mockImplementation(async () => {
    await gate;
    return "1.4.0";
  });
  const runtime = new PiCliRuntime(f.options);
  const first = runtime.supportsFactoryGoalTaskMessages();
  const second = runtime.supportsFactoryGoalTaskMessages();
  release();
  await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  expect(f.readFactoryPiVersion).toHaveBeenCalledTimes(1);
  const firstSession = await runtime.startSession(f.input);
  const secondSession = await runtime.startSession(f.input);
  expect(f.launches).toHaveLength(2);
  writeFileSync(f.executable, "replacement with a different size\n");
  await expect(runtime.startSession(f.input)).rejects.toBeInstanceOf(PiFactoryGoalPreSpawnError);
  expect(f.launches).toHaveLength(2);
  await firstSession.close();
  await secondSession.close();
});

test("an already aborted goal launch is identified as pre-spawn", async () => {
  const f = fixture();
  const runtime = new PiCliRuntime(f.options);
  const controller = new AbortController();
  controller.abort(new Error("Canceled"));
  await expect(
    runtime.startSession({ ...f.input, signal: controller.signal }),
  ).rejects.toBeInstanceOf(PiFactoryGoalPreSpawnError);
  expect(f.launches).toHaveLength(0);
});

test("a spawn failure is not falsely reported as a pre-spawn rejection", async () => {
  const f = fixture();
  const runtime = new PiCliRuntime({
    ...f.options,
    spawnProcess: () => {
      throw new Error("spawn failed");
    },
  });
  expect(await runtime.supportsFactoryGoalTaskMessages()).toBe(true);
  const error = await runtime.startSession(f.input).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(PiFactoryGoalPreSpawnError);
});

test("a hung version probe returns unsupported within the bound", async () => {
  vi.useFakeTimers();
  const f = fixture();
  let started!: () => void;
  const probeStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const runtime = new PiCliRuntime({
    ...f.options,
    readFactoryPiVersion: async () => {
      started();
      return new Promise<string>(() => {});
    },
  });
  const result = runtime.supportsFactoryGoalTaskMessages();
  await probeStarted;
  await vi.advanceTimersByTimeAsync(2_500);
  expect(await result).toBe(false);
  expect(f.launches).toHaveLength(0);
});
