import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once, EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";

import { JsonlRpcProcess } from "./jsonl-rpc-process.js";

function inMemoryChild(): ChildProcessWithoutNullStreams {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: vi.fn(() => true),
  });
  return child as unknown as ChildProcessWithoutNullStreams;
}

function transportFor(child: ChildProcessWithoutNullStreams): JsonlRpcProcess {
  return new JsonlRpcProcess({
    launch: { command: process.execPath, args: [], cwd: process.cwd() },
    logger: pino({ level: "silent" }),
    spawn: () => child,
  });
}

afterEach(() => vi.useRealTimers());

test("an EOF-only bootstrap close is bounded and never schedules a signal, even after a late exit", async () => {
  vi.useFakeTimers();
  const child = inMemoryChild();
  const kill = vi.spyOn(child, "kill");
  const transport = transportFor(child);
  const pending = transport.request({ type: "never-responds" }, null);
  const rejected = expect(pending).rejects.toThrow("bootstrap was abandoned");

  const close = transport.closeWithVerification();
  expect(transport.closeWithVerification()).toBe(close);
  expect(child.stdin.writableEnded).toBe(true);
  await rejected;
  await vi.advanceTimersByTimeAsync(2_000);
  await expect(close).resolves.toBe("uncertain");
  await transport.close();

  child.emit("exit", 0, null);
  await vi.runAllTimersAsync();
  expect(kill).not.toHaveBeenCalled();
});

test("an observed root exit still leaves descendant cleanup uncertain", async () => {
  const child = inMemoryChild();
  const kill = vi.spyOn(child, "kill");
  const transport = transportFor(child);
  const close = transport.closeWithVerification();
  child.emit("exit", 0, null);
  await expect(close).resolves.toBe("uncertain");
  await transport.close();
  expect(kill).not.toHaveBeenCalled();
});

test("a real owned process can exit on EOF without any signal or false tree-exit claim", async () => {
  const child = spawn(
    process.execPath,
    [
      "-e",
      'process.stdin.resume(); process.stdin.on("end", () => process.exit(0)); process.stdout.write("ready\\n")',
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  ) as ChildProcessWithoutNullStreams;
  await once(child.stdout, "data");
  const exited = once(child, "exit");
  const kill = vi.spyOn(child, "kill");
  const transport = transportFor(child);

  await expect(transport.closeWithVerification()).resolves.toBe("uncertain");
  await exited;
  expect(kill).not.toHaveBeenCalled();
});
