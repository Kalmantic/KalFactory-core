import { expect, test } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "../codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./test-utils/fake-app-server.js";

function fixture(
  features: Record<string, boolean> = { hooks: false, plugins: false, apps: false },
  loaded = false,
) {
  const appServer = createFakeCodexAppServer({
    "thread/loaded/list": () => ({ data: loaded ? ["thread-1"] : [] }),
    "config/read": () => ({
      config: { features, mcp_servers: { ambient: { command: "unrequested-tool" } } },
    }),
  });
  const session = new CodexAppServerAgentSession(
    {
      provider: "codex",
      cwd: "/tmp/integration-policy",
      model: "gpt-6-luna",
      thinkingOptionId: "low",
      openkalsTools: "none",
      nativeIntegrationPolicy: "explicit-only",
    },
    loaded ? { sessionId: "thread-1" } : null,
    createTestLogger(),
    async () => appServer.child,
  );
  return { session, appServer };
}

test("explicit integration policy disables inherited MCP before a turn and survives native persistence", async () => {
  const f = fixture();
  try {
    await f.session.connect();
    await f.session.startTurn("Keep the same task", { messageId: "original-task" });
    const thread = f.appServer.requests().find((request) => request.method === "thread/start");
    expect(thread?.params).toMatchObject({
      config: {
        model_reasoning_effort: "low",
        mcp_servers: { ambient: { enabled: false } },
        features: { hooks: false, plugins: false, apps: false },
      },
    });
    expect(f.session.describePersistence()?.metadata?.nativeIntegrationPolicy).toBe(
      "explicit-only",
    );
  } finally {
    await f.session.close();
  }
});

test.each(["hooks", "plugins", "apps"])(
  "unchecked %s cannot be treated as isolated",
  async (feature) => {
    const f = fixture({ hooks: false, plugins: false, apps: false, [feature]: true });
    await expect(f.session.connect()).rejects.toThrow("integration isolation");
    expect(
      f.appServer
        .requests()
        .some((request) => request.method === "thread/start" || request.method === "turn/start"),
    ).toBe(false);
  },
);

test("resuming an already-loaded native thread still reapplies the captured isolation", async () => {
  const f = fixture(undefined, true);
  try {
    await f.session.connect();
    const resume = f.appServer.requests().find((request) => request.method === "thread/resume");
    expect(resume?.params).toMatchObject({
      threadId: "thread-1",
      config: {
        mcp_servers: { ambient: { enabled: false } },
        features: { hooks: false, plugins: false, apps: false },
      },
    });
  } finally {
    await f.session.close();
  }
});
