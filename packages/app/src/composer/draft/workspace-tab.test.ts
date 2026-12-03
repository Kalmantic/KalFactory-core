import { describe, expect, test } from "vitest";

import {
  resolveDraftAgentSettings,
  resolveWorkspaceDraftAutoSubmitConfig,
  shouldAllowEmptyDraftText,
  validateDraftSubmission,
} from "./workspace-tab-core";

const baseComposerState = {
  providerDefinitions: [{ id: "codewhale" }],
  selectedProvider: "codewhale",
  isModelLoading: false,
  effectiveModelId: "",
  availableModels: [],
};

function validate(overrides = {}) {
  return validateDraftSubmission({
    text: "hello",
    allowsEmptyAutoSubmit: false,
    composerState: baseComposerState,
    autoSubmitConfig: null,
    workspaceDirectory: "/tmp/project",
    hasClient: true,
    ...overrides,
  });
}

describe("workspace draft agent model validation", () => {
  test("allows a ready provider with no models to submit without a selected model", () => {
    expect(validate({})).toBeNull();
  });

  test("keeps waiting while model defaults are loading", () => {
    expect(
      validate({
        composerState: {
          ...baseComposerState,
          isModelLoading: true,
        },
      }),
    ).toBe("Model defaults are still loading");
  });

  test("still requires a selected model when the provider exposes models", () => {
    expect(
      validate({
        composerState: {
          ...baseComposerState,
          availableModels: [{ id: "deepseek/deepseek-v4-pro" }],
        },
      }),
    ).toBe("No model is available for the selected provider");
  });
});

describe("workspace draft empty text readiness", () => {
  test("allows attachment-only retries after a fork draft create fails", () => {
    expect(
      shouldAllowEmptyDraftText({
        allowsEmptyAutoSubmit: false,
        attachments: [{ kind: "chat_history" }],
      }),
    ).toBe(true);
  });

  test("still rejects empty drafts with no auto-submit and no attachments", () => {
    expect(
      shouldAllowEmptyDraftText({
        allowsEmptyAutoSubmit: false,
        attachments: [],
      }),
    ).toBe(false);
  });
});

describe("workspace draft auto-start settings", () => {
  const submission = {
    serverId: "host-a",
    workspaceId: "workspace-a",
    draftId: "report-a",
    clientMessageId: "message-a",
    timestamp: 1,
    text: "Report progress",
    attachments: [],
  };

  test("report actions use the loaded composer selection, without a model or mode override", () => {
    expect(
      resolveWorkspaceDraftAutoSubmitConfig({ ...submission, useComposerSettings: true }),
    ).toBeNull();
    expect(resolveWorkspaceDraftAutoSubmitConfig(null)).toBeNull();
  });

  test("existing submissions retain their explicit provider and runtime settings", () => {
    expect(
      resolveWorkspaceDraftAutoSubmitConfig({
        ...submission,
        cwd: "/project",
        provider: "claude",
        model: "saved-model",
        modeId: "plan",
        thinkingOptionId: "high",
        featureValues: { fast_mode: true },
      }),
    ).toEqual({
      provider: "claude",
      model: "saved-model",
      modeId: "plan",
      thinkingOptionId: "high",
      featureValues: { fast_mode: true },
    });
  });
});

describe("the settings a draft creates its agent with", () => {
  const claudeComposer = {
    selectedProvider: "claude",
    selectedMode: "auto",
    modeOptions: [{ id: "auto" }, { id: "plan" }],
    effectiveModelId: "opus",
    effectiveThinkingOptionId: "high",
    featureValues: { fast_mode: true },
  };

  test("a handed-over Pi setup keeps none of this tab's Claude settings", () => {
    expect(
      resolveDraftAgentSettings({
        autoSubmitConfig: {
          provider: "pi",
          modeId: null,
          model: "minimax/MiniMax-M3.1-Flash",
          thinkingOptionId: null,
          featureValues: {},
        },
        composerState: claudeComposer,
      }),
    ).toEqual({
      provider: "pi",
      modeId: null,
      model: "minimax/MiniMax-M3.1-Flash",
      thinkingOptionId: null,
      featureValues: {},
    });
  });

  test("with no handed-over setup the composer's settings are used, its mode checked", () => {
    expect(
      resolveDraftAgentSettings({ autoSubmitConfig: null, composerState: claudeComposer }),
    ).toEqual({
      provider: "claude",
      modeId: "auto",
      model: "opus",
      thinkingOptionId: "high",
      featureValues: { fast_mode: true },
    });
    expect(
      resolveDraftAgentSettings({
        autoSubmitConfig: null,
        composerState: { ...claudeComposer, selectedMode: "gone" },
      }).modeId,
    ).toBe("auto");
    expect(
      resolveDraftAgentSettings({
        autoSubmitConfig: null,
        composerState: { ...claudeComposer, modeOptions: [] },
      }).modeId,
    ).toBeNull();
  });
});
