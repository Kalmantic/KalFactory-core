import { describe, expect, it, vi } from "vitest";
import { submitFactoryFloorStart } from "./factory-floor-start-submission";

describe("submitFactoryFloorStart", () => {
  it("does not send or clear a draft when no recipient slot is bound", () => {
    const clear = vi.fn();
    expect(() =>
      submitFactoryFloorStart(null, { attachments: [] }, clear, "Start unavailable"),
    ).toThrow("Start unavailable");
    expect(clear).not.toHaveBeenCalled();
  });

  it("does not send or clear a draft while the bound slot is unavailable", () => {
    const onSubmit = vi.fn();
    const clear = vi.fn();
    expect(() =>
      submitFactoryFloorStart(
        { disabled: true, onSubmit },
        { attachments: [] },
        clear,
        "Start unavailable",
      ),
    ).toThrow("Start unavailable");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it("submits and clears only after an enabled slot accepts the message", () => {
    const onSubmit = vi.fn();
    const clear = vi.fn();
    const attachments = [{ fileName: "requirements.md", sourcePath: "/tmp/requirements.md" }];
    submitFactoryFloorStart(
      { disabled: false, onSubmit },
      { attachments },
      clear,
      "Start unavailable",
    );
    expect(onSubmit).toHaveBeenCalledWith({ attachments });
    expect(clear).toHaveBeenCalledOnce();
  });
});
