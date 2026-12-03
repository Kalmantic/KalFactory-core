import { describe, expect, test, vi } from "vitest";
import type { OpenCodeV2Client } from "./v2-client.js";
import { createOpenCodeV2SessionBridge, mapV2SessionToV1 } from "./v2-session-bridge.js";

function fakeClient() {
  return {
    sessionCreate: vi.fn(async (directory: string) => ({
      id: "ses_v2",
      projectID: "proj_1",
      location: { directory },
      time: { created: 100, updated: 100 },
    })),
    sessionInterrupt: vi.fn(async () => ({})),
    sessionList: vi.fn(async () => [
      {
        id: "ses_a",
        projectID: "proj_1",
        location: { directory: "/tmp/a" },
        time: { created: 1, updated: 2 },
      },
      {
        id: "ses_b",
        projectID: "proj_1",
        location: { directory: "/tmp/b" },
        time: { created: 3, updated: 4 },
      },
    ]),
  } as unknown as OpenCodeV2Client;
}

describe("opencode v2 session bridge", () => {
  test("maps a v2 session into the v1 Session shape", () => {
    const session = mapV2SessionToV1({
      id: "ses_v2",
      projectID: "proj",
      location: { directory: "/tmp/x" },
      time: { created: 10, updated: 20 },
    });
    expect(session).toMatchObject({
      id: "ses_v2",
      directory: "/tmp/x",
      time: { created: 10, updated: 20 },
    });
    expect((session as { title: string }).title).toBe("");
  });

  test("create returns the data/error envelope the adapter reads", async () => {
    const bridge = createOpenCodeV2SessionBridge({ client: fakeClient() });
    const result = await bridge.session.create({ directory: "/tmp/x" });
    expect(result.error).toBeUndefined();
    expect(result.data?.id).toBe("ses_v2");
    expect(result.data?.directory).toBe("/tmp/x");
  });

  test("create failures surface as the error envelope, not throws", async () => {
    const client = fakeClient();
    (client.sessionCreate as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("boom"));
    const bridge = createOpenCodeV2SessionBridge({ client });
    const result = await bridge.session.create({ directory: "/tmp/x" });
    expect(result.data).toBeUndefined();
    expect((result.error as Error).message).toBe("boom");
  });

  test("abort delegates to interrupt and wraps failures", async () => {
    const client = fakeClient();
    const bridge = createOpenCodeV2SessionBridge({ client });
    const okResult = await bridge.session.abort({ sessionID: "ses_v2" });
    expect(okResult.error).toBeUndefined();
    expect(client.sessionInterrupt).toHaveBeenCalledWith("ses_v2");
    (client.sessionInterrupt as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("gone"));
    const failed = await bridge.session.abort({ sessionID: "ses_v2" });
    expect((failed.error as Error).message).toBe("gone");
  });

  test("list maps every session and filters by directory when asked", async () => {
    const bridge = createOpenCodeV2SessionBridge({ client: fakeClient() });
    const all = await bridge.experimental.session.list();
    expect(all.error).toBeUndefined();
    expect(all.data?.map((session) => session.id)).toEqual(["ses_a", "ses_b"]);
    const filtered = await bridge.experimental.session.list({ directory: "/tmp/b" });
    expect(filtered.data?.map((session) => session.id)).toEqual(["ses_b"]);
  });
});

describe("opencode v2 bridge prompt and messages", () => {
  test("promptAsync flattens text parts into the v2 text body", async () => {
    const client = fakeClient();
    (client as unknown as { sessionPrompt: ReturnType<typeof vi.fn> }).sessionPrompt = vi.fn(
      async () => ({ data: { id: "msg_1" } }),
    );
    const bridge = createOpenCodeV2SessionBridge({ client });
    const result = await bridge.session.promptAsync({
      sessionID: "ses_v2",
      parts: [{ type: "text", text: "hello" }, { type: "file" }, { type: "text", text: "world" }],
    });
    expect(result.error).toBeUndefined();
    expect(
      (client as unknown as { sessionPrompt: ReturnType<typeof vi.fn> }).sessionPrompt,
    ).toHaveBeenCalledWith("ses_v2", { text: "hello\nworld", resume: true });
  });

  test("promptAsync maps v1 pins onto the v2 model/agent switches and carries the client message id", async () => {
    const client = fakeClient();
    const calls = {
      switchModel: vi.fn(async () => ({})),
      switchAgent: vi.fn(async () => ({})),
      prompt: vi.fn(async () => ({ data: { id: "msg_1" } })),
    };
    const injected = client as unknown as Record<string, unknown>;
    injected.sessionSwitchModel = calls.switchModel;
    injected.sessionSwitchAgent = calls.switchAgent;
    injected.sessionPrompt = calls.prompt;
    const bridge = createOpenCodeV2SessionBridge({ client });
    const result = await bridge.session.promptAsync({
      sessionID: "ses_v2",
      messageID: "msg_client_1",
      parts: [{ type: "text", text: "hello" }],
      model: { providerID: "opencode", modelID: "free-model" },
      variant: "thinking",
      agent: "build",
    });
    expect(result.error).toBeUndefined();
    expect(calls.switchModel).toHaveBeenCalledWith("ses_v2", {
      id: "free-model",
      providerID: "opencode",
      variant: "thinking",
    });
    expect(calls.switchAgent).toHaveBeenCalledWith("ses_v2", "build");
    expect(calls.prompt).toHaveBeenCalledWith("ses_v2", {
      text: "hello",
      resume: true,
      id: "msg_client_1",
    });
    // The switches must land before the prompt they configure.
    expect(calls.switchModel.mock.invocationCallOrder[0]).toBeLessThan(
      calls.switchAgent.mock.invocationCallOrder[0],
    );
    expect(calls.switchAgent.mock.invocationCallOrder[0]).toBeLessThan(
      calls.prompt.mock.invocationCallOrder[0],
    );
  });

  test("promptAsync skips the switches and the id when the v1 input omits or mismatches them", async () => {
    const client = fakeClient();
    const calls = {
      switchModel: vi.fn(async () => ({})),
      switchAgent: vi.fn(async () => ({})),
      prompt: vi.fn(async () => ({ data: {} })),
    };
    const injected = client as unknown as Record<string, unknown>;
    injected.sessionSwitchModel = calls.switchModel;
    injected.sessionSwitchAgent = calls.switchAgent;
    injected.sessionPrompt = calls.prompt;
    const bridge = createOpenCodeV2SessionBridge({ client });
    const result = await bridge.session.promptAsync({
      sessionID: "ses_v2",
      // Not a v2-legal message id (^msg_): the id field must be dropped.
      messageID: "custom-id",
      parts: [{ type: "text", text: "hi" }],
    });
    expect(result.error).toBeUndefined();
    expect(calls.switchModel).not.toHaveBeenCalled();
    expect(calls.switchAgent).not.toHaveBeenCalled();
    expect(calls.prompt).toHaveBeenCalledWith("ses_v2", { text: "hi", resume: true });
  });

  test("messages maps v2 payloads into session messages", async () => {
    const client = fakeClient();
    (client as unknown as { sessionMessages: ReturnType<typeof vi.fn> }).sessionMessages = vi.fn(
      async () => [
        {
          id: "msg_u",
          type: "user",
          time: { created: 1 },
          payload: { text: "Reply with exactly: ok" },
        },
        {
          id: "msg_a",
          type: "assistant",
          agent: "build",
          model: { id: "m", providerID: "p" },
          time: { created: 2, completed: 3 },
          content: [{ type: "text", text: "ok" }],
          finish: "stop",
        },
        { id: "msg_i", type: "idle" },
      ],
    );
    const bridge = createOpenCodeV2SessionBridge({ client });
    const result = await bridge.session.messages({ sessionID: "ses_v2" });
    expect(result.error).toBeUndefined();
    expect(result.data?.map((message) => message.info.role)).toEqual(["user", "assistant"]);
    expect(result.data?.[1]?.parts[0]).toMatchObject({ type: "text", text: "ok" });
  });

  test("prompt and message failures surface in the error envelope", async () => {
    const client = fakeClient();
    (client as unknown as { sessionPrompt: ReturnType<typeof vi.fn> }).sessionPrompt = vi.fn(
      async () => {
        throw new Error("prompt rejected");
      },
    );
    (client as unknown as { sessionMessages: ReturnType<typeof vi.fn> }).sessionMessages = vi.fn(
      async () => {
        throw new Error("read failed");
      },
    );
    const bridge = createOpenCodeV2SessionBridge({ client });
    const prompted = await bridge.session.promptAsync({ sessionID: "s", parts: [] });
    expect((prompted.error as Error).message).toBe("prompt rejected");
    const read = await bridge.session.messages({ sessionID: "s" });
    expect((read.error as Error).message).toBe("read failed");
  });
});
