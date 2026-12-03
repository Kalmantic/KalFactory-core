import { describe, expect, test } from "vitest";
import type { ProviderSnapshotEntry } from "./agent-sdk-types.js";
import { planQuotaRecovery, type QuotaRecoveryInput } from "./quota-recovery-policy.js";

const provider = (id: string, model: string): ProviderSnapshotEntry => ({
  provider: id,
  status: "ready",
  enabled: true,
  authStatus: "authenticated",
  models: [{ provider: id, id: model, label: model, isDefault: true }],
});
const base = (): QuotaRecoveryInput => ({
  current: { provider: "claude", model: "claude-haiku-4-5" },
  failure: { error: "You're out of usage credits. Switch to another model to continue." },
  providers: [provider("claude", "claude-haiku-4-5"), provider("codex", "gpt-6-luna")],
});

describe("shared quota recovery selection", () => {
  test("an exhausted required binding reports its pin even when the owner filtered other candidates", () => {
    const input = base();
    input.allowedBindings = ["claude/claude-haiku-4-5"];
    input.constraints = {
      goal: { kind: "none" },
      tokens: { kind: "unbounded" },
      spendMicros: { kind: "unbounded" },
      attempts: { kind: "unbounded" },
      deadline: { kind: "unbounded" },
      pin: { kind: "required", binding: "claude/claude-haiku-4-5" },
      allowedModels: input.allowedBindings as string[],
      independentReview: { required: false, authorClass: null },
    };
    expect(planQuotaRecovery(input)).toEqual({ kind: "blocked", reason: "pin_required" });
  });
  test.each(["pi", "opencode"])(
    "a %s account limit leaves another credentialed backend eligible",
    (id) => {
      const input = base();
      input.current = { provider: id, model: "exhausted/flash" };
      input.providers = [
        {
          ...provider(id, "exhausted/mini"),
          authStatus: "unknown",
          credentialedModelIds: ["exhausted/mini", "available/flash"],
          models: [
            { provider: id, id: "exhausted/mini", label: "Same account" },
            { provider: id, id: "uncredentialed/flash", label: "Unknown account" },
            { provider: id, id: "available/flash", label: "Another account" },
          ],
        },
      ];
      expect(planQuotaRecovery(input)).toEqual({
        kind: "switch",
        binding: { provider: id, model: "available/flash" },
      });
    },
  );

  test("an unscoped aggregator source does not invent a separate account", () => {
    const input = base();
    input.current = { provider: "pi", model: "flash" };
    input.providers = [provider("pi", "available/flash")];
    expect(planQuotaRecovery(input)).toEqual({ kind: "blocked", reason: "no_available_model" });
  });

  test("an unscoped aggregator candidate cannot bypass its account cooldown", () => {
    const input = base();
    input.current = { provider: "pi", model: "exhausted/flash" };
    input.providers = [provider("pi", "unscoped-flash")];
    expect(planQuotaRecovery(input)).toEqual({ kind: "blocked", reason: "no_available_model" });
  });

  test("a cross-account alias does not disguise an exhausted backend", () => {
    const input = base();
    input.current = { provider: "pi", model: "exhausted/flash" };
    input.providers = [
      {
        ...provider("pi", "available/mini"),
        models: [
          {
            provider: "pi",
            id: "available/mini",
            label: "Ambiguous account",
            aliases: ["exhausted/mini"],
          },
        ],
      },
    ];
    expect(planQuotaRecovery(input)).toEqual({ kind: "blocked", reason: "no_available_model" });
  });
  test("moves an exhausted selected model to an available signed-in provider", () => {
    expect(planQuotaRecovery(base())).toEqual({
      kind: "switch",
      binding: { provider: "codex", model: "gpt-6-luna" },
    });
  });

  test.each([
    { code: "usageLimitExceeded", error: "Usage rejected" },
    { code: "usageLimitExceeded", error: "Weekly token budget exhausted" },
    { code: "insufficient_quota", error: "Quota exhausted" },
    { error: "You've hit your session limit · resets 3pm" },
    { error: "Credit balance is too low" },
    { error: "Free usage exceeded" },
    { error: "You exceeded your current quota, please check your plan and billing details." },
    { error: "Your account balance is too low." },
    { error: "Purchase more credits to continue." },
    { error: "Usage limit reached" },
    { code: "rate_limit_exceeded", error: "Tokens per minute exhausted" },
  ])("recognizes trusted provider exhaustion: $error", (failure) => {
    expect(planQuotaRecovery({ ...base(), failure }).kind).toBe("switch");
  });

  test.each([
    { code: "sessionBudgetExceeded", error: "Session token budget exceeded" },
    { code: "contextWindowExceeded", error: "Context window full" },
    { code: "error_max_budget_usd", error: "Previous attempt: rate limit reached" },
    { code: "error_max_turns", error: "Previous attempt: quota exceeded" },
    { code: "error_max_structured_output_retries", error: "Previous attempt: usage limit reached" },
    { error: "User goal token budget reached; quota is still available" },
    { error: "Claude Code process exited with code 1" },
    { error: "Permission required" },
    { error: "Request timed out" },
    { error: "Model is at capacity" },
    { error: "You've hit your limit of 20 turns" },
    { error: "Invalid weekly limit setting" },
  ])("does not bypass a budget or change models for other failures: $error", (failure) => {
    expect(planQuotaRecovery({ ...base(), failure })).toEqual({ kind: "not_quota" });
  });

  test("uses only enabled, ready, authenticated, selectable candidates", () => {
    const input = base();
    input.providers = [
      { ...provider("logged-out", "cheap"), authStatus: "unauthenticated" },
      { ...provider("unknown-login", "cheap"), authStatus: "unknown" },
      { ...provider("disabled", "cheap"), enabled: false },
      { ...provider("unavailable", "cheap"), status: "unavailable" },
      {
        ...provider("hidden", "cheap"),
        models: [{ provider: "hidden", id: "cheap", label: "Hidden", isSelectable: false }],
      },
      provider("pi", "minimax/minimax-flash"),
    ];
    expect(planQuotaRecovery(input)).toEqual({
      kind: "switch",
      binding: { provider: "pi", model: "minimax/minimax-flash" },
    });
  });

  test("does not jump to a large default when a configured small model is available", () => {
    const input = base();
    input.current = { provider: "opencode", model: "muse" };
    input.providers = [provider("claude", "claude-opus-5"), provider("codex", "gpt-6-luna")];
    expect(planQuotaRecovery(input)).toEqual({
      kind: "switch",
      binding: { provider: "codex", model: "gpt-6-luna" },
    });
  });

  test("uses a provider-confirmed model credential without inventing account-wide authentication", () => {
    const input = base();
    input.providers = [
      {
        ...provider("pi", "minimax/minimax-flash"),
        authStatus: "unknown",
        credentialedModelIds: ["minimax/minimax-flash"],
      },
    ];
    expect(planQuotaRecovery(input)).toEqual({
      kind: "switch",
      binding: { provider: "pi", model: "minimax/minimax-flash" },
    });
  });

  test("a configured model outside the provider's credential receipt remains unchecked", () => {
    const input = base();
    input.providers = [
      {
        ...provider("opencode", "unconfigured/muse"),
        credentialedModelIds: ["connected/other-model"],
      },
    ];
    expect(planQuotaRecovery(input)).toEqual({ kind: "blocked", reason: "no_available_model" });
  });

  test("a pro variant does not gain the cheap model's ranking from its family name", () => {
    const input = base();
    input.providers = [
      provider("codex", "gpt-6-luna-pro"),
      provider("pi", "minimax/MiniMax-M3.1-Flash"),
    ];
    expect(planQuotaRecovery(input)).toEqual({
      kind: "switch",
      binding: { provider: "pi", model: "minimax/MiniMax-M3.1-Flash" },
    });
  });

  test("honors exhausted accounts and owner eligibility, including independent review", () => {
    const input = base();
    input.providers = [
      provider("codex", "gpt-6-luna"),
      provider("pi", "minimax-flash"),
      provider("opencode", "muse"),
    ];
    input.excludedProviders = ["pi"];
    input.allowedBindings = ["opencode/muse"];
    expect(planQuotaRecovery(input)).toEqual({
      kind: "switch",
      binding: { provider: "opencode", model: "muse" },
    });
  });

  test("can use another model on the same account only for a confirmed model-specific limit", () => {
    const input = base();
    input.current = { provider: "claude", model: "claude-opus-5" };
    input.quotaScope = "model";
    input.providers = [provider("claude", "claude-haiku-4-5")];
    expect(planQuotaRecovery(input)).toEqual({
      kind: "switch",
      binding: { provider: "claude", model: "claude-haiku-4-5" },
    });
    expect(planQuotaRecovery({ ...input, quotaScope: "provider" })).toEqual({
      kind: "blocked",
      reason: "no_available_model",
    });
  });

  test("does not retry the exhausted model through one of its catalog aliases", () => {
    const input = base();
    input.current = { provider: "claude", model: "haiku" };
    input.quotaScope = "model";
    input.providers[0]!.models![0]!.aliases = ["haiku"];
    expect(planQuotaRecovery(input)).toEqual({
      kind: "switch",
      binding: { provider: "codex", model: "gpt-6-luna" },
    });
  });

  test.each(["paused", "canceled", "archived", "cleanup_unconfirmed"] as const)(
    "does not resume work that is %s",
    (blocked) => {
      expect(planQuotaRecovery({ ...base(), blocked })).toEqual({
        kind: "blocked",
        reason: blocked,
      });
    },
  );

  test("reports no available model when every eligible provider is exhausted or not checked", () => {
    const input = base();
    input.providers = [
      provider("claude", "claude-haiku-4-5"),
      { ...provider("codex", "gpt-6-luna"), authStatus: "unknown" },
    ];
    expect(planQuotaRecovery(input)).toEqual({ kind: "blocked", reason: "no_available_model" });
  });
});
