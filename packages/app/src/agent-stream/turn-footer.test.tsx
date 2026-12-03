/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (options: { web?: unknown; default?: unknown }) => options.web ?? options.default,
  },
  View: ({
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    "aria-busy": ariaBusy,
    children,
    testID,
  }: {
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityState?: { busy?: boolean };
    "aria-busy"?: boolean;
    children?: React.ReactNode;
    testID?: string;
  }) => (
    <div
      aria-busy={ariaBusy ?? accessibilityState?.busy}
      aria-label={accessibilityLabel}
      data-testid={testID}
      role={accessibilityRole}
    >
      {children}
    </div>
  ),
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function"
        ? (factory as (theme: Record<string, unknown>) => unknown)({
            spacing: { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24 },
            colors: {
              foreground: "#222",
              foregroundMuted: "#aaa",
              statusSuccess: "#3e704a",
              palette: { amber: { 500: "#f0b429", 700: "#b7791f" } },
            },
          })
        : factory,
  },
  useUnistyles: () => ({ rt: { breakpoint: "md" } }),
  withUnistyles: <T,>(component: T) => component,
}));

vi.mock("@/components/message", () => ({
  AssistantTurnFooter: () => null,
  LiveElapsed: ({ testID }: { testID?: string }) => <span data-testid={testID}>3s</span>,
  STREAM_METADATA_FONT_SIZE: 11,
}));

vi.mock("@/components/assistant-fork-menu", () => ({
  AssistantForkMenu: () => <button data-testid="running-turn-fork" type="button" />,
}));

vi.mock("./working-path", () => ({
  WorkingPath: () => <span data-testid="turn-working-path" />,
}));

vi.mock("@/components/retained-panel", () => ({
  useRetainedPanelActive: () => true,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "agentStream.working": "Working",
        "agentStream.workingAccessibility": "Agent working",
      })[key] ?? key,
  }),
}));

import { TurnFooter } from "./turn-footer";

const unusedRunningTurnStrategy = null as unknown as React.ComponentProps<
  typeof TurnFooter
>["strategy"];

describe("TurnFooter", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    root = null;
    container?.remove();
    container = null;
  });

  it("keeps the working activity cluster before the separate running-turn fork action", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <TurnFooter
          isRunning
          inFlightTurnStartedAt={new Date("2026-08-01T10:00:00.000Z")}
          host={null}
          strategy={unusedRunningTurnStrategy}
          supportsTimelineCursor
          onForkInFlightTurn={vi.fn()}
        />,
      );
    });

    const footer = container.querySelector('[data-testid="turn-working-indicator"]');
    const controls = Array.from(footer?.querySelectorAll("[data-testid]") ?? []).map((node) =>
      node.getAttribute("data-testid"),
    );

    expect(controls).toEqual([
      "turn-working-label",
      "turn-working-path",
      "turn-working-elapsed",
      "running-turn-fork",
    ]);

    const activity = container.querySelector('[data-testid="turn-working-label"]');
    expect(activity?.getAttribute("role")).toBe("progressbar");
    expect(activity?.getAttribute("aria-label")).toBe("Agent working");
    expect(activity?.getAttribute("aria-busy")).toBe("true");
    expect(activity?.textContent).toBe("Working · 3s");
  });

  it("does not render a live elapsed timer when the turn start time is absent", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");

    act(() => {
      root?.render(
        <TurnFooter
          isRunning
          inFlightTurnStartedAt={null}
          host={null}
          strategy={unusedRunningTurnStrategy}
          supportsTimelineCursor
        />,
      );
    });

    expect(container.querySelector('[data-testid="turn-working-label"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="turn-working-elapsed"]')).toBeNull();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    setIntervalSpy.mockRestore();
  });
});
