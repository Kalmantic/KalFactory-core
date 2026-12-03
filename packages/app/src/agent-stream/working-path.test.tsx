/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const motion = vi.hoisted(() => ({
  panelActive: true,
  reduceMotion: false,
}));

vi.mock("react-native", () => ({
  View: ({
    "aria-hidden": ariaHidden,
    children,
    style,
    testID,
  }: {
    "aria-hidden"?: boolean;
    children?: React.ReactNode;
    style?: Record<string, unknown> | Array<Record<string, unknown> | false | null | undefined>;
    testID?: string;
  }) => {
    const resolvedStyle = Array.isArray(style)
      ? Object.assign({}, ...style.filter(Boolean))
      : (style ?? {});
    return (
      <div
        aria-hidden={ariaHidden}
        data-background-color={resolvedStyle.backgroundColor}
        data-border-color={resolvedStyle.borderColor}
        data-testid={testID}
      >
        {children}
      </div>
    );
  },
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function"
        ? (factory as (theme: Record<string, unknown>) => unknown)({
            borderRadius: { full: 9999 },
            borderWidth: { 1: 1 },
            colors: {
              foregroundExtraMuted: "#777",
              foreground: "#111",
              statusSuccess: "#15803d",
              statusWarning: "#d97706",
            },
          })
        : factory,
  },
}));

vi.mock("react-native-reanimated", () => ({
  useReducedMotion: () => motion.reduceMotion,
}));

vi.mock("@/components/retained-panel", () => ({
  useRetainedPanelActive: () => motion.panelActive,
}));

import { WorkingPath } from "./working-path";

describe("WorkingPath", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let requestFrame: ReturnType<typeof vi.fn>;
  let cancelFrame: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    motion.panelActive = true;
    motion.reduceMotion = false;
    requestFrame = vi.fn(() => 7);
    cancelFrame = vi.fn();
    vi.stubGlobal("requestAnimationFrame", requestFrame);
    vi.stubGlobal("cancelAnimationFrame", cancelFrame);
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    root = null;
    container?.remove();
    container = null;
    vi.unstubAllGlobals();
  });

  it("renders complete, active-ring, and pending nodes while the shared pulse runs", () => {
    act(() => root?.render(<WorkingPath />));

    const path = container?.querySelector('[data-testid="turn-working-path"]');
    expect(path?.getAttribute("aria-hidden")).toBe("true");
    expect(container?.querySelector('[data-testid="turn-working-path-complete"]')).not.toBeNull();
    expect(container?.querySelector('[data-testid="turn-working-path-active"]')).not.toBeNull();
    expect(
      container?.querySelector('[data-testid="turn-working-path-active-halo"]'),
    ).not.toBeNull();
    expect(container?.querySelector('[data-testid="turn-working-path-pending"]')).not.toBeNull();
    expect(requestFrame).toHaveBeenCalledTimes(1);
  });

  it("keeps the active ring but does not schedule frames for reduced motion", () => {
    motion.reduceMotion = true;

    act(() => root?.render(<WorkingPath />));

    expect(container?.querySelector('[data-testid="turn-working-path-active"]')).not.toBeNull();
    expect(
      container?.querySelector('[data-testid="turn-working-path-active-halo"]'),
    ).not.toBeNull();
    expect(requestFrame).not.toHaveBeenCalled();
  });

  it("uses semantic green for complete and active marks, and amber for the queued mark", () => {
    act(() => root?.render(<WorkingPath />));

    expect(
      container
        ?.querySelector('[data-testid="turn-working-path"]')
        ?.getAttribute("data-background-color"),
    ).toBeNull();
    expect(
      container
        ?.querySelector('[data-testid="turn-working-path-complete"]')
        ?.getAttribute("data-background-color"),
    ).toBe("#15803d");
    expect(
      container
        ?.querySelector('[data-testid="turn-working-path-complete-rail"]')
        ?.getAttribute("data-background-color"),
    ).toBe("#15803d");
    expect(
      container
        ?.querySelector('[data-testid="turn-working-path-active"]')
        ?.getAttribute("data-border-color"),
    ).toBe("#15803d");
    expect(
      container
        ?.querySelector('[data-testid="turn-working-path-active-core"]')
        ?.getAttribute("data-background-color"),
    ).toBe("#15803d");
    expect(
      container
        ?.querySelector('[data-testid="turn-working-path-pending"]')
        ?.getAttribute("data-border-color"),
    ).toBe("#d97706");
    expect(
      container
        ?.querySelector('[data-testid="turn-working-path-queued-rail"]')
        ?.getAttribute("data-background-color"),
    ).toBe("#d97706");
  });
});
