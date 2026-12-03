import { describe, expect, it } from "vitest";
import { submitAgentInput } from "../composer/submit";
import type { ComposerAttachment } from "../attachments/types";
import { factoryStartAttachmentsFromComposer } from "./factory-start-attachments";
import { submitFactoryFloorStart } from "./factory-floor-start-submission";

describe("Factory external resource submission", () => {
  it("restores the draft and visible error without invoking Start when a snapshot is invalid", async () => {
    const attachments: ComposerAttachment[] = [
      {
        kind: "plugin_resource",
        pluginId: "linear",
        sourceId: "issues",
        sourceTitle: "Linear issue",
        sourceIcon: "CircleDot",
        item: {
          id: "a",
          identifier: "ENG-1",
          title: "Task",
          url: "https://linear.app/a/issue/ENG-1",
          text: " ",
          resourceType: "issue",
        },
      },
    ];
    let text = "work on this";
    let draft = attachments;
    let startCalls = 0;
    let clearCalls = 0;
    let error: string | null = null;
    const processing: boolean[] = [];
    const result = await submitAgentInput({
      message: text,
      attachments,
      isAgentRunning: false,
      canSubmit: true,
      queueMessage: () => {
        throw new Error("Unexpected queue");
      },
      submitMessage: async (input) => {
        const projected = factoryStartAttachmentsFromComposer(input.attachments);
        submitFactoryFloorStart(
          {
            disabled: false,
            onSubmit: () => {
              startCalls += 1;
            },
          },
          { attachments: projected },
          () => {
            clearCalls += 1;
          },
          "Start unavailable",
        );
      },
      clearDraft: () => {
        clearCalls += 1;
      },
      setUserInput: (value) => {
        text = value;
      },
      setAttachments: (value) => {
        draft = value;
      },
      setSendError: (value) => {
        error = value;
      },
      setIsProcessing: (value) => {
        processing.push(value);
      },
    });
    expect(result).toBe("failed");
    expect(text).toBe("work on this");
    expect(draft).toBe(attachments);
    expect(error).toBe("External resource snapshot is empty");
    expect(processing).toEqual([true, false]);
    expect(startCalls).toBe(0);
    expect(clearCalls).toBe(0);
  });
  it.each(["missing", "disabled"] as const)(
    "restores a valid Linear draft when the Start recipient is %s",
    async (state) => {
      const attachments: ComposerAttachment[] = [
        {
          kind: "plugin_resource",
          pluginId: "linear",
          sourceId: "issues",
          sourceTitle: "Linear issue",
          sourceIcon: "CircleDot",
          item: {
            id: "a",
            identifier: "ENG-1",
            title: "Task",
            url: "https://linear.app/a/issue/ENG-1",
            text: "Issue snapshot",
            resourceType: "issue",
          },
        },
      ];
      let text = "work on this";
      let draft = attachments;
      let error: string | null = null;
      let startCalls = 0;
      let clearCalls = 0;
      const result = await submitAgentInput({
        message: text,
        attachments,
        isAgentRunning: false,
        canSubmit: true,
        queueMessage: () => {
          throw new Error("Unexpected queue");
        },
        submitMessage: async (input) => {
          submitFactoryFloorStart(
            state === "missing"
              ? null
              : {
                  disabled: true,
                  onSubmit: () => {
                    startCalls += 1;
                  },
                },
            { attachments: factoryStartAttachmentsFromComposer(input.attachments) },
            () => {
              clearCalls += 1;
            },
            "Start unavailable",
          );
        },
        clearDraft: () => {
          clearCalls += 1;
        },
        setUserInput: (value) => {
          text = value;
        },
        setAttachments: (value) => {
          draft = value;
        },
        setSendError: (value) => {
          error = value;
        },
        setIsProcessing: () => {},
      });
      expect(result).toBe("failed");
      expect(text).toBe("work on this");
      expect(draft).toBe(attachments);
      expect(error).toBe("Start unavailable");
      expect(startCalls).toBe(0);
      expect(clearCalls).toBe(0);
    },
  );
});
