import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { readStoppedRecoveryResult } from "./recovery-turn-result.js";

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "codex-recovery-result-")),
    file = path.join(root, "rollout.jsonl");
  const identity = {
    version: 1 as const,
    requestId: "recovery",
    threadId: "thread",
    turnId: "codex-turn-0",
    nativeTurnId: "native-turn",
    closedAt: 12000,
  };
  const native = {
    threadId: identity.threadId,
    objective: "Retain this objective",
    status: "paused",
    tokenBudget: 86,
    tokensUsed: 20,
    timeUsedSeconds: 1,
    createdAt: 1,
    updatedAt: 12,
  };
  const expected = {
    kind: "recorded" as const,
    goal: {
      sessionId: native.threadId,
      objective: native.objective,
      status: "paused" as const,
      tokenBudget: native.tokenBudget,
      tokensUsed: native.tokensUsed,
      timeUsedSeconds: native.timeUsedSeconds,
      createdAt: native.createdAt,
      updatedAt: native.updatedAt,
    },
  };
  const lines = [
    { type: "session_meta", payload: { id: identity.threadId } },
    {
      timestamp: "1970-01-01T00:00:10.000Z",
      type: "event_msg",
      payload: {
        type: "task_started",
        turn_id: identity.nativeTurnId,
        turn_attribution: { turn_id: identity.nativeTurnId, turn_trigger: "goal" },
      },
    },
    {
      type: "response_item",
      metadata: { retained_source: { complete: true, id: { turn_id: identity.nativeTurnId } } },
      payload: {
        type: "message",
        status: "completed",
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", text: '{"ok":true}' }],
        internal_chat_message_metadata_passthrough: { turn_id: identity.nativeTurnId },
      },
    },
    {
      timestamp: "1970-01-01T00:00:11.200Z",
      type: "event_msg",
      payload: {
        type: "task_complete",
        turn_id: identity.nativeTurnId,
        root_turn_id: identity.nativeTurnId,
        completed_at: 11,
        last_agent_message: '{"ok":true}',
      },
    },
  ];
  await writeFile(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  const request = vi.fn(async (method: string) => {
    if (method === "thread/goal/get") return { goal: native };
    if (method === "thread/read")
      return { thread: { id: identity.threadId, path: file, status: { type: "notLoaded" } } };
    throw Error("No native mutation is allowed: " + method);
  });
  return { root, file, identity, native, expected, lines, request };
}

test("reads only the exact closed native turn and its recorded terminal time without model work", async () => {
  const f = await fixture();
  try {
    await expect(
      readStoppedRecoveryResult({
        identity: f.identity,
        expected: f.expected,
        request: f.request,
        admission: async () => {},
      }),
    ).resolves.toEqual({ resultText: '{"ok":true}', observedAt: 11200 });
    expect(f.request.mock.calls.map(([method]) => method)).toEqual([
      "thread/goal/get",
      "thread/read",
      "thread/goal/get",
      "thread/read",
    ]);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test.each([
  "thread identity",
  "native turn",
  "foreign answer",
  "different final text",
  "missing final answer",
  "completion time",
  "completion after shutdown",
  "new native work",
  "native error",
  "changed usage",
  "active goal",
  "partial write",
  "conflicting retained identity",
  "incomplete retained answer",
])("%s withholds the native result without rewriting native state", async (mode) => {
  const f = await fixture();
  try {
    if (mode === "thread identity") Object.assign(f.lines[0]!.payload, { id: "different-thread" });
    if (mode === "native turn") f.identity.nativeTurnId = "different-native-turn";
    if (mode === "foreign answer")
      Object.assign(f.lines[2]!.payload, {
        internal_chat_message_metadata_passthrough: { turn_id: "different-turn" },
      });
    if (mode === "different final text")
      Object.assign(f.lines[3]!.payload, { last_agent_message: "Different answer" });
    if (mode === "missing final answer")
      Object.assign(f.lines[2]!.payload, { phase: "commentary" });
    if (mode === "completion time") Object.assign(f.lines[3]!.payload, { completed_at: 12 });
    if (mode === "completion after shutdown") f.identity.closedAt = 11000;
    if (mode === "new native work") f.lines.push(structuredClone(f.lines[1]!));
    if (mode === "native error")
      f.lines.splice(3, 0, { type: "event_msg", payload: { type: "error", id: "native-error" } });
    if (mode === "changed usage") f.native.tokensUsed++;
    if (mode === "active goal") f.native.status = "active";
    if (mode === "conflicting retained identity")
      Object.assign(f.lines[2]!.metadata!.retained_source.id, { turn_id: "other-native-turn" });
    if (mode === "incomplete retained answer")
      Object.assign(f.lines[2]!.metadata!.retained_source, { complete: false });
    const text = f.lines.map((line) => JSON.stringify(line)).join("\n");
    await writeFile(f.file, text + (mode === "partial write" ? "" : "\n"));
    await expect(
      readStoppedRecoveryResult({
        identity: f.identity,
        expected: f.expected,
        request: f.request,
        admission: async () => {},
      }),
    ).rejects.toThrow();
    expect(
      f.request.mock.calls.every(([method]) => ["thread/goal/get", "thread/read"].includes(method)),
    ).toBe(true);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("Stop between native reads revokes inspection before retaining output", async () => {
  const f = await fixture();
  let stopped = false;
  try {
    await expect(
      readStoppedRecoveryResult({
        identity: f.identity,
        expected: f.expected,
        request: async (method) => {
          const response = await f.request(method);
          if (method === "thread/read") stopped = true;
          return response;
        },
        admission: async () => {
          if (stopped) throw Error("Stopped");
        },
      }),
    ).rejects.toThrow("Stopped");
    expect(f.request.mock.calls.map(([method]) => method)).toEqual([
      "thread/goal/get",
      "thread/read",
    ]);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
