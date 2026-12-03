import { describe, expect, test } from "vitest";
import type { StoredSchedule } from "@openkals/protocol/schedule/types";
import {
  FACTORY_AUTOMATION_PLUGIN_ID,
  normalizeScheduleAutomation,
  parseFactoryAutomationRpcResult,
  runFactoryAutomationSchedule,
} from "./factory-automation.js";

function schedule(kind: "auto-pr" | "auto-factory"): StoredSchedule {
  return {
    id: "sched-1",
    name: kind === "auto-pr" ? "Auto PR" : "Auto Factory",
    prompt: "Do the work",
    cadence: { type: "cron", expression: "0 9 * * *", timezone: "UTC" },
    target: {
      type: "new-agent",
      config: { provider: "claude", cwd: "/repo", model: "opus" },
    },
    status: "active",
    createdAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-04T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    runs: [],
    automation: {
      kind,
      ...(kind === "auto-pr" ? { priorityPrUrls: [" https://github.com/a/b/pull/1 "] } : {}),
    },
  };
}

describe("normalizeScheduleAutomation", () => {
  test("drops empty priority URLs", () => {
    expect(
      normalizeScheduleAutomation({
        kind: "auto-pr",
        priorityPrUrls: ["  ", "https://github.com/a/b/pull/1"],
      }),
    ).toEqual({
      kind: "auto-pr",
      priorityPrUrls: ["https://github.com/a/b/pull/1"],
    });
  });
});

describe("parseFactoryAutomationRpcResult", () => {
  test("reads ok and message", () => {
    expect(
      parseFactoryAutomationRpcResult({
        ok: true,
        skipped: true,
        message: "A Factory is already running.",
      }),
    ).toEqual({
      ok: true,
      skipped: true,
      message: "A Factory is already running.",
    });
  });

  test("rejects a non-object", () => {
    expect(() => parseFactoryAutomationRpcResult("nope")).toThrow(
      "Factory plugin returned an invalid Auto result",
    );
  });
});

describe("runFactoryAutomationSchedule", () => {
  test("invokes factory.auto_pr with maker and priority URLs", async () => {
    const calls: Array<{ pluginId: string; method: string; payload: unknown }> = [];
    const result = await runFactoryAutomationSchedule({
      schedule: schedule("auto-pr"),
      invokePluginRpc: async (pluginId, method, payload) => {
        calls.push({ pluginId, method, payload });
        return { ok: true, skipped: false, message: "Started Factory on PR" };
      },
    });
    expect(calls).toEqual([
      {
        pluginId: FACTORY_AUTOMATION_PLUGIN_ID,
        method: "factory.auto_pr",
        payload: {
          cwd: "/repo",
          goal: "Do the work",
          defaultMakerProvider: "claude/opus",
          priorityPrUrls: ["https://github.com/a/b/pull/1"],
        },
      },
    ]);
    expect(result).toEqual({ agentId: null, output: "Started Factory on PR" });
  });

  test("keeps an OpenCode hosted maker pin", async () => {
    const calls: Array<{ payload: unknown }> = [];
    const scheduleWithPin = schedule("auto-factory");
    scheduleWithPin.target = {
      type: "new-agent",
      config: {
        provider: "opencode",
        cwd: "/repo",
        model: "opencode/deepseek-v4-flash",
      },
    };
    await runFactoryAutomationSchedule({
      schedule: scheduleWithPin,
      invokePluginRpc: async (_pluginId, _method, payload) => {
        calls.push({ payload });
        return { ok: true, skipped: false, message: "Started Factory fx-1" };
      },
    });
    expect(calls[0]?.payload).toMatchObject({
      defaultMakerProvider: "opencode/opencode/deepseek-v4-flash",
    });
  });

  test("invokes factory.auto_factory without priority URLs", async () => {
    const calls: Array<{ pluginId: string; method: string; payload: unknown }> = [];
    const result = await runFactoryAutomationSchedule({
      schedule: schedule("auto-factory"),
      invokePluginRpc: async (pluginId, method, payload) => {
        calls.push({ pluginId, method, payload });
        return { ok: true, skipped: false, message: "Started Factory fx-1" };
      },
    });
    expect(calls).toEqual([
      {
        pluginId: FACTORY_AUTOMATION_PLUGIN_ID,
        method: "factory.auto_factory",
        payload: {
          cwd: "/repo",
          goal: "Do the work",
          defaultMakerProvider: "claude/opus",
        },
      },
    ]);
    expect(result).toEqual({ agentId: null, output: "Started Factory fx-1" });
  });

  test("throws when the plugin reports failure", async () => {
    await expect(
      runFactoryAutomationSchedule({
        schedule: schedule("auto-factory"),
        invokePluginRpc: async () => ({ ok: false, message: "Sign in to GitHub" }),
      }),
    ).rejects.toThrow("Sign in to GitHub");
  });
});
