import { beforeEach, expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { CodexAppServerClient } from "./app-server-transport.js";
import { createCodexAppServerChildProcess } from "./test-utils/fake-app-server.js";

const termination = vi.hoisted(() => ({ stop: vi.fn() }));
vi.mock("../../../../utils/tree-kill.js", () => ({ terminateWithTreeKill: termination.stop }));
beforeEach(() => {
  termination.stop.mockReset();
});

test.each(["kill-timeout", "already-exited"])(
  "a %s result cannot acknowledge complete runtime cleanup",
  async (result) => {
    const child = createCodexAppServerChildProcess();
    termination.stop.mockResolvedValue(result);
    const client = new CodexAppServerClient(child, createTestLogger());
    await expect(client.dispose()).rejects.toThrow(/unconfirmed/);
    await expect(client.dispose()).rejects.toThrow(/unconfirmed/);
    expect(termination.stop).toHaveBeenCalledTimes(1);
  },
);

test("tree shutdown is inspected before EOF can make the parent exit", async () => {
  const child = createCodexAppServerChildProcess();
  termination.stop.mockImplementation(async () => {
    expect(child.stdin.writableEnded).toBe(false);
    return "terminated";
  });
  const client = new CodexAppServerClient(child, createTestLogger());
  await client.dispose();
  expect(child.stdin.writableEnded).toBe(true);
  await client.dispose();
  expect(termination.stop).toHaveBeenCalledTimes(1);
});
