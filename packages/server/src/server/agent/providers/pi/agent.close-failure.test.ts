import { existsSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { PiRpcAgentClient } from "./agent.js";
import { FakePi } from "./test-utils/fake-pi.js";

test("a failed Pi close preserves extension assets and prevents replacement after persistence", async () => {
  const pi = new FakePi();
  const client = new PiRpcAgentClient({ logger: createTestLogger(), runtime: pi });
  const session = await client.createSession({ provider: "pi", cwd: "/tmp/pi-close-failure" });
  const files = pi.recordedLaunches[0]!.extensionPaths!;
  const close = vi.fn(async () => {
    throw new Error("Controlled process-tree inspection failure");
  });
  pi.latestSession().close = close;
  try {
    expect(files).toHaveLength(1);
    await expect(session.close()).rejects.toThrow("Pi tool cleanup is unconfirmed");
    const handle = JSON.parse(JSON.stringify(session.describePersistence()));
    expect(handle.metadata.runtimeCleanupUnconfirmed).toBe(true);
    expect(files.map(existsSync)).toEqual([true]);
    await expect(session.close()).rejects.toThrow("Pi tool cleanup is unconfirmed");
    await expect(client.resumeSession(handle)).rejects.toThrow("Pi tool cleanup is unconfirmed");
    await expect(
      client.resumeSession(handle, { model: "fixture/another-cheap-model" }),
    ).rejects.toThrow("Pi tool cleanup is unconfirmed");
    expect(close).toHaveBeenCalledOnce();
    expect(pi.recordedLaunches).toHaveLength(1);
  } finally {
    // The adapter owns no processes. Release only its retained fixture assets.
    for (const file of files) rmSync(dirname(file), { recursive: true, force: true });
  }
});
