import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { resolveQuotaRecoveryTarget, type QuotaTargetInput } from "./quota-recovery-target.js";

function fixture(): QuotaTargetInput {
  return {
    source: {
      config: { provider: "claude", cwd: "/project", modeId: "default" },
      currentModeId: "default",
      features: [],
    },
    sourceDefinition: {
      runtimeDisallowedTools: [],
      modes: [
        { id: "default", label: "Ask", icon: "shield-check", colorTier: "moderate" },
        { id: "plan", label: "Plan", icon: "shield-check", colorTier: "planning" },
        {
          id: "bypassPermissions",
          label: "Bypass",
          isUnattended: true,
          icon: "shield-check",
          colorTier: "dangerous",
        },
      ],
      defaultModeId: "default",
      isCreateConfigUnattended: ({ modeId }) => modeId === "bypassPermissions",
    },
    targetDefinition: {
      runtimeDisallowedTools: [],
      supportsExactMcpPreapproval: false,
      modes: [
        { id: "auto", label: "Ask", icon: "shield-check", colorTier: "moderate" },
        {
          id: "full-access",
          label: "Full",
          isUnattended: true,
          icon: "shield-check",
          colorTier: "dangerous",
        },
      ],
    },
    sourceFamily: "claude",
    targetFamily: "codex",
    binding: { provider: "codex", model: "gpt-6-luna" },
    entry: {
      provider: "codex",
      enabled: true,
      status: "ready",
      modes: [
        { id: "auto", label: "Ask" },
        { id: "full-access", label: "Full" },
      ],
    },
    model: {
      provider: "codex",
      id: "gpt-6-luna",
      label: "Luna",
      thinkingOptions: [{ id: "low", label: "Low" }],
      defaultThinkingOptionId: "low",
    },
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
  };
}

test("interactive Claude cannot become an unattended Codex session", () => {
  expect(resolveQuotaRecoveryTarget(fixture())).toEqual({
    provider: "codex",
    model: "gpt-6-luna",
    modeId: "auto",
    providerOptions: { sandbox_mode: "read-only", approval_policy: "on-request" },
    thinkingOptionId: "low",
  });
});

test("a retained output contract requires confirmed native target support", () => {
  const f = fixture();
  f.outputSchema = { type: "object", properties: { verdict: { type: "string" } } };
  expect(resolveQuotaRecoveryTarget(f)).toBeNull();
  f.capabilities.supportsOutputSchema = true;
  expect(resolveQuotaRecoveryTarget(f)).toMatchObject({ provider: "codex", model: "gpt-6-luna" });
});

test("planning stays read-only and bypass carries only explicit unattended permission", () => {
  const f = fixture();
  f.source.currentModeId = "plan";
  expect(resolveQuotaRecoveryTarget(f)?.providerOptions).toEqual({
    sandbox_mode: "read-only",
    approval_policy: "never",
  });
  f.source.currentModeId = "bypassPermissions";
  expect(resolveQuotaRecoveryTarget(f)).toEqual({
    provider: "codex",
    model: "gpt-6-luna",
    modeId: "full-access",
    thinkingOptionId: "low",
  });
});

test("provider-specific tool restrictions cannot disappear during a cross-provider handoff", () => {
  const f = fixture();
  f.source.config.providerOptions = { disallowedTools: ["Bash"] };
  expect(resolveQuotaRecoveryTarget(f)).toBeNull();
});

test("host-wide denied tools cannot disappear across providers or same-family profiles", () => {
  const f = fixture();
  f.sourceDefinition.runtimeDisallowedTools = ["Bash(pkill:*)"];
  expect(resolveQuotaRecoveryTarget(f)).toBeNull();
  f.targetFamily = "claude";
  f.entry.modes = [{ id: "default", label: "Ask" }];
  expect(resolveQuotaRecoveryTarget(f)).toBeNull();
  f.targetDefinition.runtimeDisallowedTools = ["Bash(pkill:*)", "Bash(killall:*)"];
  expect(resolveQuotaRecoveryTarget(f)?.modeId).toBe("default");
});

test("explicit MCP servers and exact preapprovals require corresponding target capabilities", () => {
  const f = fixture();
  f.source.config.mcpServers = { external: { type: "stdio", command: "external-tool" } };
  f.capabilities.supportsMcpServers = false;
  expect(resolveQuotaRecoveryTarget(f)).toBeNull();
  f.capabilities.supportsMcpServers = true;
  f.source.config.toolPolicy = {
    preapproved: [{ kind: "mcp", server: "external", tool: "inspect" }],
  };
  expect(resolveQuotaRecoveryTarget(f)).toBeNull();
});

test("same-family replacement retains explicit provider options and the effective source mode", () => {
  const f = fixture();
  f.targetFamily = "claude";
  f.binding = { provider: "work-claude", model: "haiku" };
  f.source.currentModeId = null;
  f.source.config.modeId = undefined;
  f.source.config.providerOptions = { disallowedTools: ["Bash"] };
  f.entry.modes = [{ id: "default", label: "Ask" }];
  expect(resolveQuotaRecoveryTarget(f)).toMatchObject({
    provider: "work-claude",
    model: "haiku",
    modeId: "default",
    providerOptions: { disallowedTools: ["Bash"] },
  });
  f.entry.modes = [];
  expect(resolveQuotaRecoveryTarget(f)).toBeNull();
});

function piSource(): QuotaTargetInput {
  const f = fixture();
  const objective = "Keep the same approved goal";
  f.sourceFamily = "pi";
  f.source.config = {
    provider: "pi",
    cwd: "/project",
    openkalsTools: "none",
    providerOptions: {
      factorySessionGoal: {
        version: 1,
        scope: "station",
        factoryId: "factory-one",
        stationId: "maker-one",
        generation: 1,
        goalId: "goal-one",
        objective,
        objectiveDigest: createHash("sha256").update(objective).digest("hex"),
      },
      factorySessionAttempt: { version: 1, attemptId: "attempt-one" },
      factoryGoalOwner: "plugin:software-factory",
    },
  };
  f.source.currentModeId = null;
  f.sourceDefinition = {
    runtimeDisallowedTools: [],
    modes: [],
    defaultModeId: null,
    isCreateConfigUnattended: () => true,
  };
  return f;
}

test("Pi ownership retires at the source while its native integration isolation follows the target", () => {
  const f = piSource();
  const captured = structuredClone(f.source.config);
  expect(resolveQuotaRecoveryTarget(f)).toEqual({
    provider: "codex",
    model: "gpt-6-luna",
    modeId: "full-access",
    thinkingOptionId: "low",
    nativeIntegrationPolicy: "explicit-only",
  });
  expect(f.source.config).toEqual(captured);
});

test.each(["same Pi", "other provider"])(
  "unknown Pi restrictions cannot disappear for %s",
  (target) => {
    const f = piSource();
    f.source.config.providerOptions!.unknownPermission = "restrict";
    if (target === "same Pi") f.targetFamily = "pi";
    expect(resolveQuotaRecoveryTarget(f)).toBeNull();
  },
);

test("an isolated Pi profile retains a stricter declared read-only mode", () => {
  const f = piSource();
  f.source.currentModeId = "read-only";
  f.sourceDefinition = {
    ...f.sourceDefinition,
    modes: [{ id: "read-only", label: "Read", icon: "eye", colorTier: "planning" }],
    isCreateConfigUnattended: () => false,
  };
  expect(resolveQuotaRecoveryTarget(f)).toMatchObject({
    providerOptions: { sandbox_mode: "read-only", approval_policy: "never" },
    nativeIntegrationPolicy: "explicit-only",
  });
});
