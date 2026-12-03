import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import * as termination from "../../../../utils/tree-kill.js";
import { ClaudeAgentClient } from "./agent.js";
import type { ClaudeQueryInput } from "./query.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test.runIf(process.platform !== "win32").each([
  { operation: "close", unconfirmed: false },
  { operation: "close", unconfirmed: true },
  { operation: "restart", unconfirmed: false },
  { operation: "restart", unconfirmed: true },
  { operation: "crash", unconfirmed: false },
  { operation: "crash", unconfirmed: true },
])(
  "$operation discovers a detached tool and reports uncertain cleanup ($unconfirmed)",
  async ({ operation, unconfirmed }) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-claude-owned-close-"));
    const childFile = path.join(cwd, "child.pid");
    const ownerExit = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    let owner: ChildProcess | undefined;
    let descendant: number | undefined;
    async function* output() {
      yield {
        type: "system",
        subtype: "init",
        session_id: "owned-close",
        model: "claude-haiku-4-5",
        permissionMode: "default",
      } as SDKMessage;
      yield {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "owned-bash",
              name: "Bash",
              input: { command: "test-owned fixture" },
            },
          ],
        },
      } as SDKMessage;
      yield {
        type: "result",
        subtype: "success",
        session_id: "owned-close",
        result: "fixture ready",
        usage: { input_tokens: 1, output_tokens: 1 },
        total_cost_usd: 0,
      } as SDKMessage;
      await Promise.race([closed.promise, ownerExit.promise]);
      yield {
        type: "assistant",
        session_id: "owned-close",
        message: { content: [{ type: "text", text: "Retired runtime output" }] },
      } as SDKMessage;
    }
    const query = Object.assign(output(), {
      close: vi.fn(() => {
        owner?.kill("SIGTERM");
        closed.resolve();
      }),
      interrupt: vi.fn(() => ownerExit.promise),
      supportedModels: vi.fn(async () => []),
      supportedCommands: vi.fn(async () => []),
    }) as unknown as Query;
    const tool = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(childFile)},String(process.pid));setInterval(()=>{},1000);`;
    const code = `const child=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(tool)}],{detached:true,stdio:'ignore'});child.unref();setInterval(()=>{},1000);`;
    const queryFactory = vi.fn(({ options }: ClaudeQueryInput) => {
      if (owner)
        return {
          supportedCommands: async () => [],
          close: () => undefined,
          interrupt: async () => undefined,
          return: async () => ({ done: true }),
        } as unknown as Query;
      owner = options.spawnClaudeCodeProcess?.({
        command: process.execPath,
        args: ["-e", code],
        cwd,
        env: process.env,
        signal: new AbortController().signal,
      });
      owner?.once("exit", () => ownerExit.resolve());
      return query;
    });
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      resolveBinary: async () => process.execPath,
      queryFactory,
    });
    const session = await client.createSession({
      provider: "claude",
      cwd,
      model: "claude-haiku-4-5",
    });
    try {
      await session.run("Initialize the local process fixture");
      await vi.waitFor(async () => {
        descendant = Number(await readFile(childFile, "utf8"));
        expect(alive(descendant)).toBe(true);
      });
      const retirementEvents: AgentStreamEvent[] = [];
      session.subscribe((event) => retirementEvents.push(event));
      const stop = async () => {
        if (operation === "close") await session.close();
        else if (operation === "crash") {
          await vi.waitFor(
            () => {
              const observation = session.describePersistence()?.metadata
                ?.runtimeObservedProcessTree as termination.ObservedProcessTree | undefined;
              expect(observation?.processes.some((row) => row.pid === descendant)).toBe(true);
            },
            { timeout: 5_000 },
          );
          owner!.kill("SIGKILL");
          await ownerExit.promise;
        } else {
          await session.setThinkingOption(null);
          await session.listCommands();
        }
      };
      if (operation === "crash") {
        if (unconfirmed)
          vi.spyOn(termination, "stopObservedProcessTree").mockResolvedValue("cleanup-unconfirmed");
        await stop();
        if (unconfirmed) expect(alive(descendant!)).toBe(true);
        else await vi.waitFor(() => expect(alive(descendant!)).toBe(false), { timeout: 5_000 });
        expect(session.describePersistence()?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
        const resumed = await client.resumeSession(session.describePersistence()!);
        await expect(resumed.startTurn("Do not start another writer")).rejects.toThrow(
          "Claude tool cleanup is unconfirmed",
        );
        await resumed.close();
        expect(queryFactory).toHaveBeenCalledOnce();
      } else if (unconfirmed) {
        vi.spyOn(termination, "terminateWithTreeKill").mockResolvedValue("kill-timeout");
        vi.spyOn(termination, "stopObservedProcessTree").mockResolvedValue("cleanup-unconfirmed");
        await expect(stop()).rejects.toThrow("Claude tool cleanup is unconfirmed.");
        expect(session.describePersistence()?.metadata?.runtimeCleanupUnconfirmed).toBe(true);
        expect(alive(descendant!)).toBe(true);
        expect(queryFactory).toHaveBeenCalledOnce();
      } else {
        await stop();
        await vi.waitFor(() => expect(alive(descendant!)).toBe(false));
        expect(queryFactory).toHaveBeenCalledTimes(operation === "restart" ? 2 : 1);
      }
      expect(
        retirementEvents.some(
          (event) =>
            event.type === "timeline" &&
            event.item.type === "assistant_message" &&
            event.item.text.includes("Retired runtime output"),
        ),
      ).toBe(false);
      expect(query.close).toHaveBeenCalledTimes(operation === "crash" ? 0 : 1);
    } finally {
      vi.restoreAllMocks();
      owner?.kill("SIGKILL");
      if (descendant && alive(descendant)) process.kill(descendant, "SIGKILL");
      closed.resolve();
      await session.close();
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);

test.runIf(process.platform !== "win32").each([
  {
    cleanup: "confirmed",
    configure: () => undefined,
    expected: "stopped",
    workerAlive: false,
    fence: undefined,
  },
  {
    cleanup: "unconfirmed",
    configure: () =>
      vi.spyOn(termination, "stopObservedProcessTree").mockResolvedValue("cleanup-unconfirmed"),
    expected:
      "Claude tool cleanup is unconfirmed. A shell or external tool may still be running. Inspect and stop that work before retrying.",
    workerAlive: true,
    fence: true,
  },
])(
  "close handles a previously observed tool after its launcher exits while Claude stays alive ($cleanup)",
  async ({ configure, expected, workerAlive, fence }) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "openkals-claude-reparented-close-"));
    const workerFile = path.join(cwd, "worker.pid");
    const bridgeFile = path.join(cwd, "bridge.pid");
    const closed = Promise.withResolvers<void>();
    let owner: ChildProcess | undefined;
    let workerPid: number | undefined;
    let bridgePid: number | undefined;
    async function* output() {
      yield {
        type: "system",
        subtype: "init",
        session_id: "reparented-close",
        model: "claude-haiku-4-5",
        permissionMode: "default",
      } as SDKMessage;
      yield {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "owned-bash",
              name: "Bash",
              input: { command: "owned reparenting fixture" },
            },
          ],
        },
      } as SDKMessage;
      yield {
        type: "result",
        subtype: "success",
        session_id: "reparented-close",
        result: "fixture ready",
        usage: { input_tokens: 1, output_tokens: 1 },
        total_cost_usd: 0,
      } as SDKMessage;
      await closed.promise;
    }
    const query = Object.assign(output(), {
      close: () => closed.resolve(),
      interrupt: async () => undefined,
      supportedModels: async () => [],
      supportedCommands: async () => [],
    }) as unknown as Query;
    const worker = `require('node:fs').writeFileSync(${JSON.stringify(workerFile)},String(process.pid));setInterval(()=>{},1000);`;
    const bridge = `require('node:fs').writeFileSync(${JSON.stringify(bridgeFile)},String(process.pid));const worker=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(worker)}],{detached:true,stdio:'ignore'});worker.unref();setInterval(()=>{},1000);`;
    const ownerCode = `const bridge=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(bridge)}],{stdio:'ignore'});process.stdin.on('data',()=>bridge.kill('SIGTERM'));setInterval(()=>{},1000);`;
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      resolveBinary: async () => process.execPath,
      queryFactory: ({ options }: ClaudeQueryInput) => {
        owner = options.spawnClaudeCodeProcess?.({
          command: process.execPath,
          args: ["-e", ownerCode],
          cwd,
          env: process.env,
          signal: new AbortController().signal,
        });
        return query;
      },
    });
    const session = await client.createSession({
      provider: "claude",
      cwd,
      model: "claude-haiku-4-5",
    });
    try {
      await session.run("Initialize the local reparenting fixture");
      await vi.waitFor(
        async () => {
          workerPid = Number(await readFile(workerFile, "utf8"));
          bridgePid = Number(await readFile(bridgeFile, "utf8"));
          const observation = session.describePersistence()?.metadata
            ?.runtimeObservedProcessTree as termination.ObservedProcessTree | undefined;
          expect(observation?.processes.some((row) => row.pid === workerPid)).toBe(true);
        },
        { timeout: 5_000 },
      );
      owner!.stdin!.write("orphan\n");
      await vi.waitFor(() => expect(alive(bridgePid!)).toBe(false));
      expect(alive(owner!.pid!)).toBe(true);
      expect(alive(workerPid!)).toBe(true);
      configure();
      const outcome = await session.close().then(
        () => "stopped",
        (error: Error) => error.message,
      );
      expect(outcome).toBe(expected);
      await vi.waitFor(() => expect(alive(workerPid!)).toBe(workerAlive));
      expect(session.describePersistence()?.metadata?.runtimeCleanupUnconfirmed).toBe(fence);
    } finally {
      vi.restoreAllMocks();
      owner?.kill("SIGKILL");
      if (bridgePid && alive(bridgePid)) process.kill(bridgePid, "SIGKILL");
      if (workerPid && alive(workerPid)) process.kill(workerPid, "SIGKILL");
      if (workerPid) await vi.waitFor(() => expect(alive(workerPid!)).toBe(false));
      closed.resolve();
      await session.close();
      await rm(cwd, { recursive: true, force: true });
    }
  },
  15_000,
);
