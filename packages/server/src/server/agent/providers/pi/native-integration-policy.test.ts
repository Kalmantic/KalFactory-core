import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, test, onTestFinished } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { PiRpcAgentClient } from "./agent.js";
import { FakePi } from "./test-utils/fake-pi.js";

test("Pi explicit integration policy disables discovered extensions and MCP without requiring a Factory goal", async () => {
  const pi = new FakePi();
  const client = new PiRpcAgentClient({ logger: createTestLogger(), runtime: pi });
  const session = await client.createSession({
    provider: "pi",
    cwd: "/tmp/pi-isolation",
    model: "minimax/fixture-flash",
    nativeIntegrationPolicy: "explicit-only",
  });
  const root = await mkdtemp(path.join(tmpdir(), "pi-isolation-resume-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  pi.latestSession().state.sessionFile = path.join(root, "session.jsonl");
  await writeFile(
    pi.latestSession().state.sessionFile!,
    JSON.stringify({ type: "session", version: 3, id: "test-session" }) + "\n",
  );
  const handle = session.describePersistence();
  expect(pi.recordedLaunches[0]?.argv).toEqual(
    expect.arrayContaining(["--no-extensions", "--no-mcp"]),
  );
  expect(handle?.metadata?.nativeIntegrationPolicy).toBe("explicit-only");
  await session.close();
  if (!handle) throw Error("Expected native persistence");
  const resumed = await client.resumeSession(handle, { nativeIntegrationPolicy: undefined });
  try {
    expect(pi.recordedLaunches[1]?.argv).toEqual(
      expect.arrayContaining(["--no-extensions", "--no-mcp"]),
    );
    expect(resumed.describePersistence()?.metadata?.nativeIntegrationPolicy).toBe("explicit-only");
  } finally {
    await resumed.close();
  }
});

test("required MCP cannot be silently dropped by an isolated Pi target", async () => {
  const pi = new FakePi();
  const client = new PiRpcAgentClient({ logger: createTestLogger(), runtime: pi });
  const config = {
    provider: "pi",
    cwd: "/tmp/pi-isolation",
    nativeIntegrationPolicy: "explicit-only" as const,
    mcpServers: { external: { type: "stdio" as const, command: "external-tool" } },
  };
  expect(await client.supportsNativeIntegrationPolicy(config)).toBe(false);
  await expect(client.createSession(config)).rejects.toThrow("cannot load explicit MCP servers");
  expect(pi.recordedLaunches).toHaveLength(0);
});
