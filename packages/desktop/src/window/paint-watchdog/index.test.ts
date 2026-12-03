import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { describe, expect, it } from "vitest";

import {
  nextBlankRendererAction,
  type PaintProbe,
  type PaintWatchdogClock,
  rendererHasPainted,
  setupRendererPaintWatchdog,
} from ".";

class ClosingWebContents extends EventEmitter {
  probeResult: Promise<PaintProbe> = Promise.resolve({ painted: true, visibilityState: "visible" });
  reloadCount = 0;
  executedSources: string[] = [];

  isDestroyed(): boolean {
    return false;
  }

  isLoadingMainFrame(): boolean {
    return false;
  }

  executeJavaScript(source: string): Promise<PaintProbe> {
    this.executedSources.push(source);
    return this.probeResult;
  }

  reload(): void {
    this.reloadCount += 1;
  }
}

class ClosingWindow extends EventEmitter {
  readonly contents = new ClosingWebContents();
  private closed = false;

  get webContents(): ClosingWebContents {
    if (this.closed) {
      throw new TypeError("Object has been destroyed");
    }
    return this.contents;
  }

  isDestroyed(): boolean {
    return this.closed;
  }

  close(): void {
    this.closed = true;
    this.emit("closed");
  }
}

class ManualClock implements PaintWatchdogClock {
  private pending: (() => void) | null = null;
  scheduledCount = 0;

  setTimeout(callback: () => void): ReturnType<typeof setTimeout> {
    this.pending = callback;
    this.scheduledCount += 1;
    return 1 as unknown as ReturnType<typeof setTimeout>;
  }

  clearTimeout(): void {
    this.pending = null;
  }

  hasPendingProbe(): boolean {
    return this.pending !== null;
  }

  fire(): void {
    const callback = this.pending;
    if (!callback) {
      throw new Error("Expected a scheduled paint probe");
    }
    this.pending = null;
    callback();
  }
}

describe("paint-watchdog", () => {
  it("detaches load listeners after the BrowserWindow is destroyed", () => {
    const window = new ClosingWindow();
    setupRendererPaintWatchdog(window as unknown as BrowserWindow);

    expect(window.contents.listenerCount("did-finish-load")).toBe(1);
    expect(window.contents.listenerCount("did-fail-load")).toBe(1);
    expect(() => window.close()).not.toThrow();
    expect(window.contents.listenerCount("did-finish-load")).toBe(0);
    expect(window.contents.listenerCount("did-fail-load")).toBe(0);
  });

  it("cancels a scheduled probe when the window closes", () => {
    const window = new ClosingWindow();
    const clock = new ManualClock();
    setupRendererPaintWatchdog(window as unknown as BrowserWindow, clock);

    window.contents.emit("did-finish-load");
    expect(clock.hasPendingProbe()).toBe(true);
    window.close();
    expect(clock.hasPendingProbe()).toBe(false);
    expect(window.contents.executedSources).toEqual([]);
  });

  it("does not reload after an in-flight paint probe resolves after close", async () => {
    const window = new ClosingWindow();
    const clock = new ManualClock();
    let resolveProbe!: (probe: PaintProbe) => void;
    window.contents.probeResult = new Promise((resolve) => {
      resolveProbe = resolve;
    });
    setupRendererPaintWatchdog(window as unknown as BrowserWindow, clock);

    window.contents.emit("did-finish-load");
    clock.fire();
    window.close();
    resolveProbe({ painted: false, visibilityState: "visible" });
    await window.contents.probeResult;

    expect(window.contents.reloadCount).toBe(0);
    window.contents.emit("did-finish-load");
    expect(clock.scheduledCount).toBe(1);
  });

  it("does not show blank-renderer help after a second probe resolves after close", async () => {
    const window = new ClosingWindow();
    const clock = new ManualClock();
    setupRendererPaintWatchdog(window as unknown as BrowserWindow, clock);

    window.contents.probeResult = Promise.resolve({ painted: false, visibilityState: "visible" });
    window.contents.emit("did-finish-load");
    clock.fire();
    await window.contents.probeResult;
    expect(window.contents.reloadCount).toBe(1);

    let resolveProbe!: (probe: PaintProbe) => void;
    window.contents.probeResult = new Promise((resolve) => {
      resolveProbe = resolve;
    });
    window.contents.emit("did-finish-load");
    clock.fire();
    window.close();
    resolveProbe({ painted: false, visibilityState: "visible" });
    await window.contents.probeResult;

    expect(window.contents.executedSources).toHaveLength(2);
    expect(window.contents.reloadCount).toBe(1);
  });

  describe("nextBlankRendererAction", () => {
    it("reloads once when the renderer never painted", () => {
      expect(nextBlankRendererAction({ painted: false, autoReloads: 0, helpShown: false })).toBe(
        "reload",
      );
    });

    it("shows Reload help after the automatic reload still leaves a blank window", () => {
      expect(nextBlankRendererAction({ painted: false, autoReloads: 1, helpShown: false })).toBe(
        "help",
      );
    });

    it("does not loop after help is on screen", () => {
      expect(nextBlankRendererAction({ painted: false, autoReloads: 1, helpShown: true })).toBe(
        "none",
      );
    });

    it("stops watching once React has mounted", () => {
      expect(nextBlankRendererAction({ painted: true, autoReloads: 0, helpShown: false })).toBe(
        "none",
      );
    });
  });

  describe("rendererHasPainted", () => {
    it("treats #root children as a successful paint", () => {
      expect(rendererHasPainted({ painted: true, help: false })).toBe(true);
    });

    it("does not treat the Reload overlay as a successful paint", () => {
      expect(rendererHasPainted({ painted: false, help: true })).toBe(false);
    });
  });
});
