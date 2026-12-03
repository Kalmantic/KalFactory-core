import { describe, expect, it, vi } from "vitest";
import {
  createDaemonWatchdog,
  type DaemonHealth,
  UNRESPONSIVE_RESTART_MS,
} from "./daemon-watchdog";

function harness(healths: DaemonHealth[], restartResult = true) {
  let clock = 0;
  let index = 0;
  const restart = vi.fn(async () => restartResult);
  const notify = vi.fn();
  const watchdog = createDaemonWatchdog({
    probe: async () => healths[Math.min(index++, healths.length - 1)]!,
    restart,
    notify,
    log: () => {},
    now: () => clock,
  });
  return {
    restart,
    notify,
    tick: async (advanceMs = 10_000) => {
      clock += advanceMs;
      await watchdog.tick();
    },
  };
}

describe("daemon watchdog", () => {
  it("restarts a daemon that died with its lock left and tells the user", async () => {
    const h = harness(["healthy", "crashed", "healthy"]);
    await h.tick();
    await h.tick();
    await h.tick();
    expect(h.restart).toHaveBeenCalledTimes(1);
    expect(h.restart).toHaveBeenCalledWith("crashed");
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "open-Factory restarted" }),
    );
  });

  it("never undoes a clean stop", async () => {
    const h = harness(["stopped"]);
    for (let i = 0; i < 5; i++) await h.tick();
    expect(h.restart).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("waits out a busy daemon and restarts one that stays unresponsive", async () => {
    const h = harness(["unresponsive"]);
    await h.tick();
    await h.tick(UNRESPONSIVE_RESTART_MS - 1);
    expect(h.restart).not.toHaveBeenCalled();
    await h.tick(1);
    expect(h.restart).toHaveBeenCalledWith("unresponsive");
  });

  it("a daemon that answers again resets the unresponsive clock", async () => {
    const h = harness(["unresponsive", "healthy", "unresponsive"]);
    await h.tick();
    await h.tick(UNRESPONSIVE_RESTART_MS - 1000);
    await h.tick(UNRESPONSIVE_RESTART_MS - 1000);
    expect(h.restart).not.toHaveBeenCalled();
  });

  it("stops after three restarts in ten minutes and says so once", async () => {
    const h = harness(["crashed"]);
    for (let i = 0; i < 6; i++) await h.tick();
    expect(h.restart).toHaveBeenCalledTimes(3);
    const needsYou = h.notify.mock.calls.filter(([m]) => m.title === "open-Factory needs you");
    expect(needsYou).toHaveLength(1);
  });

  it("stays quiet when built-in management is off", async () => {
    const h = harness(["crashed"], false);
    await h.tick();
    expect(h.restart).toHaveBeenCalledTimes(1);
    expect(h.notify).not.toHaveBeenCalled();
  });
});
