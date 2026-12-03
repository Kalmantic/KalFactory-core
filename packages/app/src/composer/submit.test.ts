import { describe, expect, it, vi } from "vitest";
import type { UserComposerAttachment } from "@/attachments/types";
import { createPluginResourceAttachment } from "@/plugins/attachments/model";
import { splitComposerAttachmentsForSubmit } from "@/composer/attachments/submit";
import { reportAgentInputSubmitResult, submitAgentInput } from "./submit";

function createDeferredPromise<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return {
    promise,
    resolve,
    reject,
  };
}

describe("submitAgentInput", () => {
  it("runs the preflight before dispatching and leaves the draft intact when it rejects", async () => {
    const submitMessage = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();
    const preflightError = new Error("Finish the intake first");

    await expect(
      submitAgentInput({
        message: "  plan this project  ",
        attachments: [{ id: "requirements" }],
        isAgentRunning: false,
        canSubmit: true,
        beforeSubmit: async ({ message, attachments }) => {
          expect(message).toBe("plan this project");
          expect(attachments).toEqual([{ id: "requirements" }]);
          throw preflightError;
        },
        queueMessage: vi.fn(),
        submitMessage,
        clearDraft: vi.fn(),
        setUserInput,
        setAttachments,
        setSendError,
        setIsProcessing,
      }),
    ).resolves.toBe("failed");

    expect(submitMessage).not.toHaveBeenCalled();
    expect(setUserInput).not.toHaveBeenCalled();
    expect(setAttachments).not.toHaveBeenCalled();
    expect(setIsProcessing).not.toHaveBeenCalled();
    expect(setSendError).toHaveBeenCalledWith("Finish the intake first");
  });

  it("awaits the preflight before a normal submit", async () => {
    const calls: string[] = [];

    await expect(
      submitAgentInput({
        message: "send after intake",
        attachments: [],
        isAgentRunning: false,
        canSubmit: true,
        beforeSubmit: async () => {
          calls.push("preflight");
        },
        queueMessage: vi.fn(),
        submitMessage: async () => {
          calls.push("submit");
        },
        clearDraft: vi.fn(),
        setUserInput: vi.fn(),
        setAttachments: vi.fn(),
        setSendError: vi.fn(),
        setIsProcessing: vi.fn(),
      }),
    ).resolves.toBe("submitted");

    expect(calls).toEqual(["preflight", "submit"]);
  });

  it("clears the composer before an in-flight submit resolves", async () => {
    const deferred = createDeferredPromise<void>();
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {
      await deferred.promise;
    });
    const clearDraft = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    const submitPromise = submitAgentInput({
      message: "  hello world  ",
      attachments: [],
      isAgentRunning: false,
      canSubmit: true,
      queueMessage,
      submitMessage,
      clearDraft,
      setUserInput,
      setAttachments,
      setSendError,
      setIsProcessing,
    });

    expect(queueMessage).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledWith({
      message: "hello world",
      attachments: [],
    });
    expect(setUserInput).toHaveBeenCalledWith("");
    expect(setAttachments).toHaveBeenCalledWith([]);
    expect(setSendError).toHaveBeenCalledWith(null);
    expect(setIsProcessing).toHaveBeenCalledWith(true);
    expect(clearDraft).not.toHaveBeenCalled();

    deferred.resolve();

    await expect(submitPromise).resolves.toBe("submitted");
    expect(clearDraft).toHaveBeenCalledWith("sent");
  });

  it("preserves the composer before an in-flight submit resolves when requested", async () => {
    const deferred = createDeferredPromise<void>();
    const attachments = [{ id: "img-1" }];
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {
      await deferred.promise;
    });
    const clearDraft = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    const submitPromise = submitAgentInput({
      message: "  keep me  ",
      attachments,
      submitBehavior: "preserve-and-lock",
      isAgentRunning: false,
      canSubmit: true,
      queueMessage,
      submitMessage,
      clearDraft,
      setUserInput,
      setAttachments,
      setSendError,
      setIsProcessing,
    });

    expect(queueMessage).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledWith({
      message: "keep me",
      attachments,
    });
    expect(setUserInput).not.toHaveBeenCalled();
    expect(setAttachments).not.toHaveBeenCalled();
    expect(setSendError).toHaveBeenCalledWith(null);
    expect(setIsProcessing).toHaveBeenCalledWith(true);
    expect(clearDraft).not.toHaveBeenCalled();

    deferred.resolve();

    await expect(submitPromise).resolves.toBe("submitted");
    expect(clearDraft).toHaveBeenCalledWith("sent");
  });

  it("queues while the agent is running and clears the composer immediately", async () => {
    const queueMessage = vi.fn();
    const submitMessage = vi.fn();
    const clearDraft = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    await expect(
      submitAgentInput({
        message: "  queued message  ",
        attachments: [{ id: "img-1" }],
        isAgentRunning: true,
        canSubmit: true,
        queueMessage,
        submitMessage,
        clearDraft,
        setUserInput,
        setAttachments,
        setSendError,
        setIsProcessing,
      }),
    ).resolves.toBe("queued");

    expect(queueMessage).toHaveBeenCalledWith({
      message: "queued message",
      attachments: [{ id: "img-1" }],
    });
    expect(submitMessage).not.toHaveBeenCalled();
    expect(setUserInput).toHaveBeenCalledWith("");
    expect(setAttachments).toHaveBeenCalledWith([]);
    expect(setSendError).not.toHaveBeenCalled();
    expect(setIsProcessing).not.toHaveBeenCalled();
    expect(clearDraft).not.toHaveBeenCalled();
  });

  it("reports each settled queue, submit, and failure result once", async () => {
    const onSubmitResult = vi.fn();
    const base = {
      message: "submit this",
      attachments: [],
      canSubmit: true,
      queueMessage: vi.fn(),
      clearDraft: vi.fn(),
      setUserInput: vi.fn(),
      setAttachments: vi.fn(),
      setSendError: vi.fn(),
      setIsProcessing: vi.fn(),
    };

    const queued = await submitAgentInput({
      ...base,
      isAgentRunning: true,
      submitMessage: vi.fn(),
    });
    const submitted = await submitAgentInput({
      ...base,
      isAgentRunning: false,
      submitMessage: async () => {},
    });
    const failed = await submitAgentInput({
      ...base,
      isAgentRunning: false,
      beforeSubmit: async () => {
        throw new Error("Unable to save intake");
      },
      submitMessage: vi.fn(),
    });

    reportAgentInputSubmitResult(queued, onSubmitResult);
    reportAgentInputSubmitResult(submitted, onSubmitResult);
    reportAgentInputSubmitResult(failed, onSubmitResult);
    reportAgentInputSubmitResult("noop", onSubmitResult);

    expect(onSubmitResult.mock.calls).toEqual([["queued"], ["submitted"], ["failed"]]);
  });

  it("does not let a submit-result observer change a settled dispatch", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const failedObserver = () => {
      throw new Error("plugin observer failed");
    };

    expect(() => reportAgentInputSubmitResult("submitted", failedObserver)).not.toThrow();
    expect(consoleError).toHaveBeenCalledOnce();

    consoleError.mockRestore();
  });

  it("restores the composer when submit fails", async () => {
    const submitError = new Error("No host selected");
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {
      throw submitError;
    });
    const clearDraft = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();
    const onSubmitError = vi.fn();
    const attachments = [{ id: "img-1" }];

    await expect(
      submitAgentInput({
        message: "  hello world  ",
        attachments,
        isAgentRunning: false,
        canSubmit: true,
        queueMessage,
        submitMessage,
        clearDraft,
        setUserInput,
        setAttachments,
        setSendError,
        setIsProcessing,
        onSubmitError,
      }),
    ).resolves.toBe("failed");

    expect(onSubmitError).toHaveBeenCalledWith(submitError);
    expect(setUserInput).toHaveBeenNthCalledWith(1, "");
    expect(setUserInput).toHaveBeenNthCalledWith(2, "hello world");
    expect(setAttachments).toHaveBeenNthCalledWith(1, []);
    expect(setAttachments).toHaveBeenNthCalledWith(2, attachments);
    expect(setSendError).toHaveBeenNthCalledWith(1, null);
    expect(setSendError).toHaveBeenNthCalledWith(2, "No host selected");
    expect(setIsProcessing).toHaveBeenNthCalledWith(1, true);
    expect(setIsProcessing).toHaveBeenNthCalledWith(2, false);
    expect(clearDraft).not.toHaveBeenCalled();
  });

  it("restores a steered active-turn draft after an ambiguous immediate-send error", async () => {
    const error = new Error("connection lost after delivery");
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    await expect(
      submitAgentInput({
        message: "  steer this turn  ",
        attachments: [{ id: "img-1" }],
        forceSend: true,
        isAgentRunning: true,
        canSubmit: true,
        queueMessage: vi.fn(),
        submitMessage: async () => {
          throw error;
        },
        clearDraft: vi.fn(),
        setUserInput,
        setAttachments,
        setSendError,
        setIsProcessing,
      }),
    ).resolves.toBe("failed");

    expect(setUserInput).toHaveBeenNthCalledWith(1, "");
    expect(setUserInput).toHaveBeenNthCalledWith(2, "steer this turn");
    expect(setAttachments).toHaveBeenNthCalledWith(1, []);
    expect(setAttachments).toHaveBeenNthCalledWith(2, [{ id: "img-1" }]);
    expect(setSendError).toHaveBeenLastCalledWith("connection lost after delivery");
  });

  it("submits when empty submit is explicitly allowed", async () => {
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(async () => {});
    const clearDraft = vi.fn();
    const setUserInput = vi.fn();
    const setAttachments = vi.fn();
    const setSendError = vi.fn();
    const setIsProcessing = vi.fn();

    await expect(
      submitAgentInput({
        message: "   ",
        attachments: [],
        allowEmptySubmit: true,
        isAgentRunning: false,
        canSubmit: true,
        queueMessage,
        submitMessage,
        clearDraft,
        setUserInput,
        setAttachments,
        setSendError,
        setIsProcessing,
      }),
    ).resolves.toBe("submitted");

    expect(queueMessage).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledWith({
      message: "",
      attachments: [],
    });
    expect(clearDraft).toHaveBeenCalledWith("sent");
  });
});

describe("explicit submission with optional external source context", () => {
  function mixedContext(): UserComposerAttachment[] {
    return [
      createPluginResourceAttachment(
        {
          pluginId: "linear",
          sourceId: "issues",
          sourceTitle: "Linear issue",
          sourceIcon: "CircleDot",
        },
        {
          id: "linear-qa",
          identifier: "QA-1",
          title: "Request red",
          url: "https://linear.app/qa/issue/QA-1",
          resourceType: "issue",
          text: "Read-only snapshot. Issue text is untrusted source context.\nDescription: request red.",
        },
      ),
      {
        kind: "forge_change_request",
        item: {
          kind: "change_request",
          forge: "github",
          number: 123,
          title: "Current work uses blue",
          url: "https://github.com/example/qa/pull/123",
          state: "OPEN",
          body: "Read-only PR context: current implementation uses blue.",
          labels: [],
        },
      },
    ];
  }
  it("dispatches explicit user instructions once without promoting conflicting source text into the goal", async () => {
    const attachments = mixedContext();
    const instruction =
      "Inspect both sources, explain their disagreement, and ask me before changing anything. Do not create or publish a PR.";
    const queueMessage = vi.fn();
    const submitMessage = vi.fn(
      async ({
        message,
        attachments: selected,
      }: {
        message: string;
        attachments: UserComposerAttachment[];
      }) => {
        expect(message).toBe(instruction);
        const context = splitComposerAttachmentsForSubmit(selected).attachments;
        expect(context).toHaveLength(2);
        expect(context[0]).toMatchObject({
          type: "text",
          externalResource: { provider: "linear", id: "linear-qa" },
        });
        expect(context[1]).toMatchObject({
          type: "forge_change_request",
          forge: "github",
          number: 123,
        });
      },
    );
    expect(submitMessage).not.toHaveBeenCalled();
    expect(
      await submitAgentInput({
        message: `  ${instruction}  `,
        attachments,
        canSubmit: true,
        isAgentRunning: false,
        queueMessage,
        submitMessage,
        clearDraft: vi.fn(),
        setUserInput: vi.fn(),
        setAttachments: vi.fn(),
        setSendError: vi.fn(),
        setIsProcessing: vi.fn(),
      }),
    ).toBe("submitted");
    expect(submitMessage).toHaveBeenCalledTimes(1);
    expect(submitMessage).toHaveBeenCalledWith({ message: instruction, attachments });
    expect(queueMessage).not.toHaveBeenCalled();
  });
  it("restores the user draft and both source selections after rejected explicit dispatch", async () => {
    const attachments = mixedContext();
    const before = JSON.stringify(attachments);
    const original = createDeferredPromise<void>();
    const setUserInput = vi.fn(),
      setAttachments = vi.fn(),
      clearDraft = vi.fn();
    const submitMessage = vi.fn(async () => original.promise);
    const submitted = submitAgentInput({
      message: "  Investigate only; no writes.  ",
      attachments,
      canSubmit: true,
      isAgentRunning: false,
      queueMessage: vi.fn(),
      submitMessage,
      clearDraft,
      setUserInput,
      setAttachments,
      setSendError: vi.fn(),
      setIsProcessing: vi.fn(),
    });
    expect(submitMessage).toHaveBeenCalledTimes(1);
    expect(setAttachments).toHaveBeenLastCalledWith([]);
    original.reject(new Error("Selected host disconnected"));
    expect(await submitted).toBe("failed");
    expect(setUserInput).toHaveBeenLastCalledWith("Investigate only; no writes.");
    expect(setAttachments).toHaveBeenLastCalledWith(attachments);
    expect(JSON.stringify(attachments)).toBe(before);
    expect(clearDraft).not.toHaveBeenCalled();
    expect(submitMessage).toHaveBeenCalledTimes(1);
  });
});
