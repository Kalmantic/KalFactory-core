import { describe, expect, it } from "vitest";
import {
  acceptReloadGuard,
  parseReloadGuard,
  readFactoryReloadBlock,
  reloadGuardTitle,
  visibleReloadBlockers,
} from "./plugin-reload-guard";

const running = {
  factoryId: "fac_1",
  name: "Cart",
  status: "running",
  workspaceId: "ws-1",
};

describe("parseReloadGuard", () => {
  it("keeps a reason-only refusal without interpreting an empty blocker list as permission", () => {
    expect(
      parseReloadGuard({ ok: false, message: "Station is finishing a merge.", blockers: [] }),
    ).toEqual({ ok: false, message: "Station is finishing a merge.", blockers: [] });
  });

  it("normalizes null, blank, and absent reasons for the client fallback", () => {
    for (const message of [null, "   ", undefined]) {
      expect(
        parseReloadGuard({ ok: false, ...(message === undefined ? {} : { message }) }),
      ).toEqual({
        ok: false,
        message: null,
        blockers: [],
      });
    }
  });

  it("drops delivered Factories from the blocker list", () => {
    const parsed = parseReloadGuard({
      ok: false,
      message: "blocked",
      blockers: [
        running,
        { ...running, factoryId: "fac_2", name: "Done", status: "delivered_single_path" },
      ],
    });
    expect(parsed?.blockers.map((blocker) => blocker.name)).toEqual(["Cart"]);
  });
});

describe("acceptReloadGuard", () => {
  it("discards a result from a previous host", () => {
    const view = { ok: false, message: "blocked", blockers: [running] };
    expect(acceptReloadGuard("host-a", "host-b", view)).toBeNull();
    expect(acceptReloadGuard("host-a", "host-a", view)).toBe(view);
  });
});

describe("visibleReloadBlockers", () => {
  it("shows three until the list is expanded", () => {
    const blockers = [1, 2, 3, 4].map((index) => ({
      factoryId: `fac_${index}`,
      name: `Factory ${index}`,
      status: "running",
      workspaceId: "ws-1",
    }));
    expect(visibleReloadBlockers(blockers, false)).toHaveLength(3);
    expect(visibleReloadBlockers(blockers, true)).toHaveLength(4);
  });
});

describe("reloadGuardTitle", () => {
  it("names the count and switches to ready", () => {
    expect(reloadGuardTitle(false, 2).count).toBe(2);
    expect(reloadGuardTitle(true, 2).key).toBe("settings.plugins.reloadGuard.ready");
  });
});

describe("readFactoryReloadBlock", () => {
  it("returns the guard reason when Factory refuses without named blockers", async () => {
    expect(
      await readFactoryReloadBlock("software-factory", async () => ({
        ok: false,
        message: "Station is finishing a merge.",
        blockers: [],
      })),
    ).toEqual({ ok: false, message: "Station is finishing a merge.", blockers: [] });
  });

  it("asks the Factory guard and skips other plugins", async () => {
    const blocked = await readFactoryReloadBlock("software-factory", async () => ({
      ok: false,
      message: "blocked",
      blockers: [running],
    }));
    expect(blocked?.blockers[0]?.name).toBe("Cart");
    expect(
      await readFactoryReloadBlock("profiler", async () => ({ ok: false, message: "x" })),
    ).toBeNull();
    expect(
      await readFactoryReloadBlock("software-factory", async () => {
        throw new Error("missing rpc");
      }),
    ).toBeNull();
  });
});
