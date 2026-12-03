import { describe, expect, test } from "vitest";
import type { FactorySnapshot } from "./factory-local";
import { assertFactoryCanStillWaitForMakerPermission } from "./factory-permission-readiness";

function snapshot(input: {
  status: string;
  makerStatus: string;
  error?: string;
  decision?: string;
}): FactorySnapshot {
  return {
    factoryId: "factory_disposable",
    revision: 3,
    status: input.status,
    error: input.error ?? null,
    pendingDecision: input.decision ? { id: input.decision } : null,
    watch: {
      tasks: [
        {
          id: "station_maker",
          role: "implementation",
          status: input.makerStatus,
          provider: "opencode/opencode-go/glm-5.3",
        },
      ],
    },
  };
}

describe("Factory permission wait fail-fast", () => {
  test("keeps polling while Maker can still reach permission", () => {
    expect(() =>
      assertFactoryCanStillWaitForMakerPermission(
        snapshot({ status: "forming", makerStatus: "waiting" }),
      ),
    ).not.toThrow();
    expect(() =>
      assertFactoryCanStillWaitForMakerPermission(
        snapshot({ status: "running", makerStatus: "running" }),
      ),
    ).not.toThrow();
  });

  test("stops immediately on the retained public quota outcome", () => {
    expect(() =>
      assertFactoryCanStillWaitForMakerPermission(
        snapshot({
          status: "waiting_for_provider",
          makerStatus: "failed",
          error: "Provider usage limit reached.",
          decision: "waiting_for_provider",
        }),
      ),
    ).toThrow(
      'Factory Maker ended before permission: {"status":"waiting_for_provider","decision":"waiting_for_provider","hasError":true,"makerStatus":"failed","makerProvider":"opencode/opencode-go/glm-5.3"}',
    );
  });

  test.each([
    ["running", "failed"],
    ["running", "canceled"],
    ["running", "completed"],
    ["archived", "running"],
    ["failed", "running"],
    ["needs_attention", "running"],
  ])("stops when %s Factory has %s Maker before permission", (status, makerStatus) => {
    expect(() =>
      assertFactoryCanStillWaitForMakerPermission(snapshot({ status, makerStatus })),
    ).toThrow("Factory Maker ended before permission");
  });
});
