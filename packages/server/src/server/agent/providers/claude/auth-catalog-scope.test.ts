import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { ClaudeAgentClient } from "./agent.js";

const { probe } = vi.hoisted(() => ({
  probe: vi.fn(async (_input: Record<string, unknown>) => "authenticated" as const),
}));
vi.mock("./auth-status.js", () => ({
  CLAUDE_AUTH_TIMEOUT_MS: 1_500,
  probeClaudeAuthStatus: probe,
}));

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
  probe.mockClear();
});

describe("Claude catalog authentication scope", () => {
  test("passes the workspace directory to the auth probe", async () => {
    const configDir = await mkdtemp(path.join(tmpdir(), "claude-scope-test-"));
    dirs.push(configDir);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      configDir,
      resolveVersion: async () => "2.1.219",
    });
    const context = {
      signal: new AbortController().signal,
      runActivity: async <T>(_name: string, operation: () => Promise<T>) => operation(),
    };
    const workspace = await client.fetchCatalog(
      { scope: "workspace", cwd: "/synthetic/project", force: false },
      context,
    );
    expect(workspace.authStatus).toBe("authenticated");
    expect(workspace.models.length).toBeGreaterThan(0);
    expect(probe).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/synthetic/project" }));
    probe.mockClear();

    const global = await client.fetchCatalog({ scope: "global", force: false }, context);
    expect(global.authStatus).toBe("authenticated");
    expect(probe).toHaveBeenCalledOnce();
    expect(probe.mock.calls[0]?.[0]).not.toHaveProperty("cwd");
  });
});
