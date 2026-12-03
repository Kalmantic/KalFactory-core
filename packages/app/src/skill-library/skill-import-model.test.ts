import { describe, expect, it, vi } from "vitest";
import type { SkillImportPreview, SkillLibrarySnapshot } from "@openkals/protocol/messages";
import { openSkillImportForm, skillErrorMessage } from "./skill-import-model";

const preview: SkillImportPreview = {
  importId: "imp-1",
  id: "review-agent",
  name: "Review Agent",
  description: "Find bugs",
  source: { kind: "git", url: "https://github.com/a/b" },
  files: [{ path: "SKILL.md", bytes: 10 }],
  fileCount: 1,
  totalBytes: 10,
  replaces: false,
};
const snapshot: SkillLibrarySnapshot = { root: "/h/skills", revision: 1, skills: [], builtin: [] };

function transport() {
  return {
    previewImport: vi.fn(async () => preview),
    install: vi.fn(async () => snapshot),
    discard: vi.fn(async () => undefined),
  };
}

describe("skill import form", () => {
  it("previews a git source with optional ref and subpath, then installs", async () => {
    const io = transport();
    const onInstalled = vi.fn();
    const form = openSkillImportForm({ transport: io, kind: "git", onInstalled });
    expect(form.getState().canPreview).toBe(false);
    form.setField("url", " https://github.com/a/b ");
    form.setField("subpath", "skills/review");
    await form.requestPreview();
    expect(io.previewImport).toHaveBeenCalledWith({
      kind: "git",
      url: "https://github.com/a/b",
      subpath: "skills/review",
    });
    expect(form.getState()).toMatchObject({ step: "preview", preview });
    await form.install();
    expect(io.install).toHaveBeenCalledWith("imp-1");
    expect(onInstalled).toHaveBeenCalledWith(snapshot, preview);
    form.close();
    expect(io.discard).not.toHaveBeenCalled();
  });

  it("an empty source asks for input without a request", async () => {
    const io = transport();
    const form = openSkillImportForm({ transport: io, kind: "local" });
    await form.requestPreview();
    expect(form.getState()).toMatchObject({ step: "source", missingSource: true });
    expect(io.previewImport).not.toHaveBeenCalled();
  });

  it("keeps the source and shows the daemon's reason when a preview fails", async () => {
    const io = transport();
    io.previewImport.mockRejectedValueOnce(
      new Error("Request failed: No SKILL.md at the top of the skill folder."),
    );
    const form = openSkillImportForm({ transport: io, kind: "url" });
    form.setField("url", "https://example.com/x.zip");
    await form.requestPreview();
    expect(form.getState()).toMatchObject({
      step: "source",
      error: "No SKILL.md at the top of the skill folder.",
      fields: { url: "https://example.com/x.zip" },
    });
  });

  it("back and close discard an uninstalled preview on the host", async () => {
    const io = transport();
    const form = openSkillImportForm({ transport: io, kind: "local" });
    form.setField("path", "/skills/review");
    await form.requestPreview();
    form.back();
    expect(io.discard).toHaveBeenCalledWith("imp-1");
    await form.requestPreview();
    form.close();
    expect(io.discard).toHaveBeenCalledTimes(2);
  });

  it("an update opens on its preview", () => {
    const form = openSkillImportForm({ transport: transport(), kind: "git", preview });
    expect(form.getState()).toMatchObject({ step: "preview", preview });
    expect(skillErrorMessage("nope")).toBeNull();
  });
});
