import { describe, expect, it, vi } from "vitest";
import { createInRunWorkspace } from "./ports.js";

describe("the healer's workspace", () => {
  it("goes in by the run's folder when the run names a workspace the daemon archived", async () => {
    const create = vi.fn(async (workspaceId: string | null) => {
      if (workspaceId) throw new Error(`Workspace ${workspaceId} not found`);
      return "agent_healer";
    });
    await expect(createInRunWorkspace("wks_old", create)).resolves.toBe("agent_healer");
    expect(create.mock.calls).toEqual([["wks_old"], [null]]);
  });

  it("keeps every other failure", async () => {
    const create = vi.fn(async () => {
      throw new Error("provider claude is not ready");
    });
    await expect(createInRunWorkspace("wks_live", create)).rejects.toThrow("not ready");
    expect(create).toHaveBeenCalledTimes(1);
  });
});
