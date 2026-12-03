import { describe, expect, it } from "vitest";

import { parseAgyStreamLine } from "./stream.js";

describe("parseAgyStreamLine", () => {
  it("reads init conversation ids", () => {
    expect(
      parseAgyStreamLine(
        JSON.stringify({ event: "init", conversation_id: "conv-1", init: { cwd: "/tmp" } }),
      ),
    ).toEqual({ type: "init", conversationId: "conv-1" });
  });

  it("streams assistant text deltas", () => {
    expect(
      parseAgyStreamLine(
        JSON.stringify({
          event: "step_update",
          step_update: { step_type: "agent_response", text_delta: "SMOKE_OK\n" },
        }),
      ),
    ).toEqual({ type: "text", text: "SMOKE_OK\n" });
  });

  it("maps write_to_file tool steps", () => {
    expect(
      parseAgyStreamLine(
        JSON.stringify({
          event: "step_update",
          step_update: {
            step_index: 6,
            state: "ACTIVE",
            step_type: "tool",
            tool_name: "write_to_file",
            tool_info: { name: "write_to_file", parameters: { TargetFile: "/tmp/SMOKE.md" } },
          },
        }),
      ),
    ).toEqual({
      type: "tool_start",
      callId: "step-6",
      name: "write_to_file",
      detail: { type: "write", filePath: "/tmp/SMOKE.md" },
    });
  });

  it("maps a successful result and usage", () => {
    expect(
      parseAgyStreamLine(
        JSON.stringify({
          event: "result",
          result: {
            conversation_id: "conv-1",
            status: "SUCCESS",
            response: "SMOKE_OK\n",
            usage: { input_tokens: 10, output_tokens: 4, cache_read_tokens: 2 },
          },
        }),
      ),
    ).toEqual({
      type: "result",
      status: "SUCCESS",
      response: "SMOKE_OK\n",
      conversationId: "conv-1",
      usage: { inputTokens: 10, cachedInputTokens: 2, outputTokens: 4 },
    });
  });

  it("ignores malformed json", () => {
    expect(parseAgyStreamLine("not-json")).toBeNull();
  });
});
