import { describe, expect, it, vi } from "vitest";
import { handleComposerUploadShortcut } from "./upload-shortcut";

describe("composer upload shortcut", () => {
  it("opens the picker only for an active, focused, available editor", () => {
    const pickFile = vi.fn();
    expect(
      handleComposerUploadShortcut({
        isActiveComposer: true,
        isEditorFocused: true,
        canPickFile: true,
        pickFile,
      }),
    ).toBe(true);
    expect(pickFile).toHaveBeenCalledTimes(1);
  });

  it("consumes the shortcut without opening a picker when the editor is unavailable or not focused", () => {
    const pickFile = vi.fn();
    for (const input of [
      { isEditorFocused: true, canPickFile: false },
      { isEditorFocused: false, canPickFile: true },
    ]) {
      expect(handleComposerUploadShortcut({ isActiveComposer: true, ...input, pickFile })).toBe(
        true,
      );
    }
    expect(pickFile).not.toHaveBeenCalled();
  });

  it("leaves inactive composers unhandled", () => {
    const pickFile = vi.fn();
    expect(
      handleComposerUploadShortcut({
        isActiveComposer: false,
        isEditorFocused: true,
        canPickFile: true,
        pickFile,
      }),
    ).toBe(false);
    expect(pickFile).not.toHaveBeenCalled();
  });
});
