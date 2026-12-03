/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { clearManualRunMode, manualRunMode, setManualRunMode, useRunMode } from "./run-mode-store";

describe("run mode store", () => {
  it("keeps the choice with the chat", () => {
    act(() => setManualRunMode("agent_a", "factory"));
    expect(manualRunMode("agent_a")).toBe("factory");
    expect(manualRunMode("agent_b")).toBeNull();
  });

  it("a manual choice wins over the detected mode", () => {
    const { result } = renderHook(() => useRunMode("agent_c", "agent"));
    expect(result.current.mode).toBe("agent");
    act(() => result.current.setMode("pr"));
    expect(result.current.mode).toBe("pr");
    expect(result.current.manual).toBe("pr");
  });

  it("falls back to detection when the chat has no choice", () => {
    const { result } = renderHook(() => useRunMode("agent_d", "factory"));
    expect(result.current.mode).toBe("factory");
    expect(result.current.manual).toBeNull();
  });

  it("forgets the choice when the chat is cleared", () => {
    act(() => setManualRunMode("agent_e", "pr"));
    act(() => clearManualRunMode("agent_e"));
    expect(manualRunMode("agent_e")).toBeNull();
  });
});
