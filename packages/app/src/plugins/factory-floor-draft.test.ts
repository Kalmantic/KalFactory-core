import { expect, test, vi } from "vitest";
import type { DraftInput } from "@/stores/draft-store/state";
import { handoffFactoryDraft } from "./factory-floor-draft";

function fixture() {
  const sourceKey = "factory-floor-start:host:workspace",
    targetKey = "host:new-agent";
  const source: DraftInput = {
    text: "Please fix the retained Factory",
    attachments: [
      {
        kind: "file",
        attachment: {
          type: "uploaded_file",
          id: "requirements",
          fileName: "requirements.md",
          mimeType: "text/markdown",
          size: 12,
          path: "/private/requirements.md",
        },
      },
    ],
  };
  const drafts = new Map<string, DraftInput>([[sourceKey, source]]);
  const store: Parameters<typeof handoffFactoryDraft>[0]["store"] = {
    getDraftInput: (key) => drafts.get(key),
    saveDraftInput: vi.fn(({ draftKey, draft }) => {
      drafts.set(draftKey, draft);
    }),
    clearDraftInput: vi.fn(({ draftKey }) => {
      expect(drafts.get(targetKey)).toEqual(source);
      drafts.delete(draftKey);
    }),
  };
  return { sourceKey, targetKey, source, drafts, store };
}

test("a recovered agent retains the no-agent text and files before the old draft clears", () => {
  const f = fixture();
  expect(handoffFactoryDraft(f)).toBe(true);
  expect(f.drafts.get(f.targetKey)).toEqual(f.source);
  expect(f.drafts.has(f.sourceKey)).toBe(false);
  expect(handoffFactoryDraft(f)).toBe(false);
});

test.each(["text", "attachments"])(
  "an existing recipient's %s draft retains both independent drafts",
  (kind) => {
    const f = fixture(),
      target: DraftInput = {
        text: kind === "text" ? "Existing unsent direction" : "",
        attachments: kind === "attachments" ? f.source.attachments : [],
      };
    f.drafts.set(f.targetKey, target);
    expect(handoffFactoryDraft(f)).toBe(false);
    expect(f.drafts.get(f.targetKey)).toEqual(target);
    expect(f.drafts.get(f.sourceKey)).toEqual(f.source);
  },
);

test("a failed destination save leaves the original text and attachments available", () => {
  const f = fixture();
  vi.mocked(f.store.saveDraftInput).mockImplementationOnce(() => {
    throw new Error("Save failed");
  });
  expect(() => handoffFactoryDraft(f)).toThrow("Save failed");
  expect(f.drafts.get(f.sourceKey)).toEqual(f.source);
  expect(f.store.clearDraftInput).not.toHaveBeenCalled();
});

test("attachment-only drafts reach the replacement conversation", () => {
  const f = fixture();
  f.source.text = "";
  expect(handoffFactoryDraft(f)).toBe(true);
  expect(f.drafts.get(f.targetKey)!.attachments).toEqual(f.source.attachments);
});

test("a draft is never cleared into its own key", () => {
  const f = fixture();
  expect(handoffFactoryDraft({ ...f, targetKey: f.sourceKey })).toBe(false);
  expect(f.drafts.get(f.sourceKey)).toEqual(f.source);
});
