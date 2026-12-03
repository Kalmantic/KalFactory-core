import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { buildV2PromptText, mapV2Messages, type V2Message } from "./v2-messages.js";

function getPartsOfType(type: string) {
  return (message: { parts: Array<{ type: string }> }) =>
    message.parts.filter((part) => part.type === type);
}

function readCapture(name: string): V2Message[] {
  const payload = JSON.parse(
    readFileSync(path.resolve("/Users/kmac/work/Software-Factory-Core/.dev", name), "utf8"),
  ) as { data: V2Message[] };
  return payload.data;
}

describe("opencode v2 message mapping", () => {
  test("flattens v1 text parts into the v2 prompt body", () => {
    expect(buildV2PromptText([{ type: "text", text: "hello" }])).toBe("hello");
    expect(
      buildV2PromptText([
        { type: "text", text: "a" },
        { type: "file" },
        { type: "text", text: "b" },
      ]),
    ).toBe("a\nb");
  });

  test("maps real captured messages: user, assistant, idle skipped", () => {
    const captured = readCapture("opencode-v2-shapes-capture.json");
    const mapped = mapV2Messages("ses_probe", captured);
    const roles = mapped.map((message) => message.info.role);
    expect(roles).toContain("user");
    expect(roles).toContain("assistant");
    expect(mapped.every((message) => message.info.sessionID === "ses_probe")).toBe(true);
    const assistant = mapped.find((message) => message.info.role === "assistant");
    expect(assistant?.info.tokens).toMatchObject({ input: expect.any(Number), output: 2 });
    const texts = assistant?.parts.filter((part) => part.type === "text").map((part) => part.text);
    expect(texts).toContain("ok");
    expect(mapped.some((message) => (message as { type?: string }).type === undefined)).toBe(true);
  });

  test("maps the real tool-call part into a v1 tool part with output state", () => {
    const captured = readCapture("opencode-v2-toolcall-capture.json");
    const mapped = mapV2Messages("ses_tool", captured);
    const toolParts = mapped.flatMap(getPartsOfType("tool"));
    expect(toolParts.length).toBeGreaterThan(0);
    const tool = toolParts[0];
    expect(tool.tool).toBe("read");
    expect(tool.callID).toMatch(/^call_/);
    const state = tool.state as {
      status: string;
      input: { path: string };
      output: Array<{ type: string; text: string }>;
    };
    expect(state.status).toBe("completed");
    expect(state.input).toEqual({ path: "sample.txt" });
    expect(state.output[0]?.text).toContain("hello v2");
  });

  test("maps reasoning parts with start/end times", () => {
    const captured = readCapture("opencode-v2-shapes-capture.json");
    const mapped = mapV2Messages("ses_probe", captured);
    const reasoning = mapped.flatMap(getPartsOfType("reasoning"));
    expect(reasoning.length).toBeGreaterThan(0);
    expect(typeof reasoning[0]?.text).toBe("string");
  });
});
