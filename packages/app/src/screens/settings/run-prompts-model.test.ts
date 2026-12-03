import { describe, expect, it, vi } from "vitest";
import { openRunPromptsModel, runPromptDirty, type RunPromptsView } from "./run-prompts-model";

function view(revision: number, brief = "Default brief.", custom = false): RunPromptsView {
  return {
    schemaVersion: 1,
    revision,
    prompts: [
      { kind: "brief", text: brief, defaultText: "Default brief.", custom, maxLength: 20 },
      { kind: "verification", text: "Check.", defaultText: "Check.", custom: false, maxLength: 40 },
      { kind: "handoff", text: "Hand.", defaultText: "Hand.", custom: false, maxLength: 40 },
    ],
  };
}

describe("run prompts settings model", () => {
  it("loads, edits, and saves the selected prompt with its revision", async () => {
    const invoke = vi.fn(async (method: string, _input: unknown) =>
      method === "factory.run-prompts.get" ? view(0) : view(1, "Ask less.", true),
    );
    const model = openRunPromptsModel({ invoke });
    await model.load();
    expect(model.getState()).toMatchObject({ status: "loaded", draft: "Default brief." });
    model.edit("  Ask less.  ");
    expect(runPromptDirty(model.getState())).toBe(true);
    await model.save();
    expect(invoke).toHaveBeenLastCalledWith("factory.run-prompts.save", {
      expectedRevision: 0,
      kind: "brief",
      text: "Ask less.",
    });
    expect(model.getState()).toMatchObject({ saved: true, draft: "Ask less." });
    expect(runPromptDirty(model.getState())).toBe(false);
  });

  it("validates length and emptiness before sending", async () => {
    const invoke = vi.fn(async () => view(0));
    const model = openRunPromptsModel({ invoke });
    await model.load();
    model.edit("x".repeat(21));
    await model.save();
    expect(model.getState().error).toBe("tooLong");
    model.edit("   ");
    await model.save();
    expect(model.getState().error).toBe("empty");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("resets to the default and reports a stale revision", async () => {
    const invoke = vi.fn(async (method: string, _input: unknown) => {
      if (method === "factory.run-prompts.get") return view(2, "Mine.", true);
      if (method === "factory.run-prompts.reset") return view(3);
      throw new Error("Run prompts changed elsewhere. Reload the settings and try again.");
    });
    const model = openRunPromptsModel({ invoke });
    await model.load();
    await model.reset();
    expect(invoke).toHaveBeenLastCalledWith("factory.run-prompts.reset", {
      expectedRevision: 2,
      kind: "brief",
    });
    expect(model.getState().draft).toBe("Default brief.");
    model.select("verification");
    model.edit("Stricter.");
    await model.save();
    expect(model.getState()).toMatchObject({ error: "stale", draft: "Stricter." });
  });
});
