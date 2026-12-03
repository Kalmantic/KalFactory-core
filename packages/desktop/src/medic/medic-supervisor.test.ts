import { describe, expect, it, vi } from "vitest";
import { createMedicSupervisor, type SupervisedChild } from "./medic-supervisor";

function fakeChild() {
  let onExit: ((code: number | null, signal: string | null) => void) | null = null;
  const child: SupervisedChild & { exit: (code: number) => void } = {
    once: (_event, listener) => {
      onExit = listener;
      return child;
    },
    kill: vi.fn(() => true),
    exit: (code) => onExit?.(code, null),
  };
  return child;
}

function harness() {
  let clock = 0;
  const children: ReturnType<typeof fakeChild>[] = [];
  const notify = vi.fn();
  const scheduled: (() => void)[] = [];
  const supervisor = createMedicSupervisor({
    spawn: () => {
      const child = fakeChild();
      children.push(child);
      return child;
    },
    notify,
    log: () => {},
    now: () => clock,
    schedule: (run) => scheduled.push(run),
  });
  return {
    supervisor,
    children,
    notify,
    crash: () => {
      children.at(-1)!.exit(1);
      clock += 1_000;
      scheduled.shift()?.();
    },
  };
}

describe("Medic supervisor", () => {
  it("restarts Medic when it exits", () => {
    const h = harness();
    h.supervisor.start();
    h.crash();
    expect(h.children).toHaveLength(2);
    expect(h.supervisor.running).toBe(true);
  });

  it("stops after three restarts in ten minutes and says so once", () => {
    const h = harness();
    h.supervisor.start();
    for (let i = 0; i < 5; i += 1) h.crash();
    expect(h.children).toHaveLength(4);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify.mock.calls[0]![0].body).toContain("Your runs keep going");
  });

  it("does not restart a Medic the app stopped", () => {
    const h = harness();
    h.supervisor.start();
    h.supervisor.stop();
    h.children[0]!.exit(0);
    expect(h.children).toHaveLength(1);
    expect(h.children[0]!.kill).toHaveBeenCalledWith("SIGTERM");
  });
});

const MINUTE = 60_000;

function watched(heartbeatAt: () => number | null) {
  let clock = 0;
  const children: ReturnType<typeof fakeChild>[] = [];
  const scheduled: (() => void)[] = [];
  let tick: (() => void) | null = null;
  const supervisor = createMedicSupervisor({
    spawn: () => {
      const child = fakeChild();
      children.push(child);
      return child;
    },
    notify: () => {},
    log: () => {},
    now: () => clock,
    schedule: (run) => scheduled.push(run),
    heartbeat: async () => heartbeatAt(),
    every: (check) => {
      tick = check;
      return () => {
        tick = null;
      };
    },
  });
  return {
    supervisor,
    children,
    scheduled,
    /** Moves the clock on and lets the watch look once. */
    async after(ms: number) {
      clock += ms;
      tick?.();
      await Promise.resolve();
      await Promise.resolve();
    },
    get watching() {
      return tick !== null;
    },
  };
}

describe("Medic supervisor heartbeat", () => {
  it("restarts a Medic that is alive but stopped checking", async () => {
    let beat: number | null = 0;
    const h = watched(() => beat);
    h.supervisor.start();
    await h.after(5 * MINUTE);
    beat = 5 * MINUTE;
    await h.after(5 * MINUTE);
    expect(h.children[0]!.kill).not.toHaveBeenCalled();

    await h.after(6 * MINUTE);
    expect(h.children[0]!.kill).toHaveBeenCalledWith("SIGKILL");
    h.children[0]!.exit(1);
    h.scheduled.shift()?.();
    expect(h.children).toHaveLength(2);
  });

  it("gives a Medic it just started time to write its first heartbeat", async () => {
    const h = watched(() => null);
    h.supervisor.start();
    await h.after(9 * MINUTE);
    expect(h.children[0]!.kill).not.toHaveBeenCalled();
    await h.after(2 * MINUTE);
    expect(h.children[0]!.kill).toHaveBeenCalledWith("SIGKILL");
  });

  it("stops watching when the app stops Medic", async () => {
    const h = watched(() => 0);
    h.supervisor.start();
    h.supervisor.stop();
    expect(h.watching).toBe(false);
    await h.after(30 * MINUTE);
    expect(h.children[0]!.kill).toHaveBeenCalledTimes(1);
    expect(h.children[0]!.kill).toHaveBeenCalledWith("SIGTERM");
  });
});
