/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentProfileAppearanceField } from "./agent-profile-appearance-field";

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  const View = ReactModule.forwardRef<HTMLDivElement, { children?: React.ReactNode }>(
    ({ children }, ref) => ReactModule.createElement("div", { ref }, children),
  );
  return {
    Platform: {
      OS: "web",
      select: <T,>(values: { web?: T; default?: T }) => values.web ?? values.default,
    },
    View,
    Pressable: ({
      children,
      onPress,
      disabled,
      accessibilityLabel,
      accessibilityRole,
      testID,
    }: {
      children?:
        | React.ReactNode
        | ((state: { pressed: boolean; hovered: boolean }) => React.ReactNode);
      onPress?: () => void;
      disabled?: boolean;
      accessibilityLabel?: string;
      accessibilityRole?: string;
      testID?: string;
    }) =>
      ReactModule.createElement(
        "button",
        {
          type: "button",
          disabled,
          "aria-label": accessibilityLabel,
          role: accessibilityRole,
          "data-testid": testID,
          onClick: onPress,
        },
        typeof children === "function" ? children({ pressed: false, hovered: false }) : children,
      ),
  };
});

vi.mock("@/components/ui/combobox", async () => {
  const ReactModule = await import("react");
  return {
    Combobox: ({ open, children }: { open: boolean; children?: React.ReactNode }) =>
      open ? ReactModule.createElement("div", null, children) : null,
  };
});

vi.mock("@/components/ui/form-field", async () => {
  const ReactModule = await import("react");
  return {
    Field: ({ children }: { children?: React.ReactNode }) =>
      ReactModule.createElement("div", null, children),
  };
});

vi.mock("../internal/agent-profile-glyph", async () => {
  const ReactModule = await import("react");
  return {
    AgentProfileGlyph: ({ icon, color }: { icon?: string; color?: string }) =>
      ReactModule.createElement("span", { "data-icon": icon, "data-color": color }),
  };
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  vi.unstubAllGlobals();
});

describe("AgentProfileAppearanceField", () => {
  it("preserves a saved legacy color ID when the icon changes", () => {
    const onChange = vi.fn();
    act(() => {
      root?.render(
        <AgentProfileAppearanceField
          label="Profile icon"
          icon="code"
          color="teal"
          onChange={onChange}
          triggerTestID="profile-appearance-trigger"
        />,
      );
    });

    act(() => {
      container
        ?.querySelector<HTMLButtonElement>('[data-testid="profile-appearance-trigger"]')
        ?.click();
    });
    act(() => {
      container
        ?.querySelector<HTMLButtonElement>('[data-testid="agent-profile-icon-cell-terminal"]')
        ?.click();
    });

    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith({ icon: "terminal", color: "teal" });
    expect(container?.querySelector('[data-testid^="agent-profile-color-cell-"]')).toBeNull();
  });
});
