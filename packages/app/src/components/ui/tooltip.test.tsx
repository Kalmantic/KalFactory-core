import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { Pressable, Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveActualSide, Tooltip, TooltipTrigger } from "./tooltip";

vi.mock("@/constants/platform", () => ({
  isWeb: true,
  isNative: false,
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
}));

vi.mock("@gorhom/portal", () => ({
  Portal: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@gorhom/bottom-sheet", () => ({
  useBottomSheetModalInternal: () => null,
}));

vi.mock("react-native-reanimated", () => ({
  default: {
    View: "div",
  },
  FadeIn: {},
  FadeOut: {},
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (styles: unknown) => styles,
  },
}));

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(() => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
  vi.stubGlobal("Node", dom.window.Node);
  vi.stubGlobal("navigator", dom.window.navigator);

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
  }
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

function renderTrigger({
  childDisabled,
  onPress,
}: {
  childDisabled: boolean;
  onPress: () => void;
}): void {
  act(() => {
    root?.render(
      <Tooltip>
        <TooltipTrigger asChild>
          <Pressable disabled={childDisabled} onPress={onPress} testID="trigger">
            <Text>Send</Text>
          </Pressable>
        </TooltipTrigger>
      </Tooltip>,
    );
  });
}

function pressTrigger(): void {
  const trigger = container?.querySelector('[data-testid="trigger"]');
  expect(trigger).not.toBeNull();

  act(() => {
    trigger?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}

describe("TooltipTrigger", () => {
  it("keeps an asChild trigger disabled when the child is disabled", () => {
    const onPress = vi.fn();

    renderTrigger({ childDisabled: true, onPress });
    pressTrigger();

    expect(onPress).not.toHaveBeenCalled();
  });

  it("keeps an asChild trigger interactive when the child is not disabled", () => {
    const onPress = vi.fn();

    renderTrigger({ childDisabled: false, onPress });
    pressTrigger();

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("closes an open tooltip on Escape", () => {
    const onOpenChange = vi.fn();
    act(() => {
      root?.render(
        <Tooltip open onOpenChange={onOpenChange}>
          <TooltipTrigger>
            <Text>Pin</Text>
          </TooltipTrigger>
        </Tooltip>,
      );
    });

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("resolveActualSide", () => {
  it("flips away from a viewport edge before clamping would overlap the trigger", () => {
    expect(
      resolveActualSide({
        triggerRect: { x: 0, y: 246, width: 24, height: 24 },
        contentSize: { width: 100, height: 50 },
        displayArea: { x: 0, y: 0, width: 320, height: 320 },
        side: "bottom",
        offset: 6,
      }),
    ).toBe("top");
  });

  it("uses the padded, offset content size for every requested side", () => {
    const displayArea = { x: 0, y: 0, width: 320, height: 320 };
    const contentSize = { width: 50, height: 50 };
    const offset = 6;

    expect(
      resolveActualSide({
        triggerRect: { x: 50, y: 50, width: 24, height: 24 },
        contentSize,
        displayArea,
        side: "top",
        offset,
      }),
    ).toBe("bottom");
    expect(
      resolveActualSide({
        triggerRect: { x: 50, y: 50, width: 24, height: 24 },
        contentSize,
        displayArea,
        side: "left",
        offset,
      }),
    ).toBe("right");
    expect(
      resolveActualSide({
        triggerRect: { x: 246, y: 50, width: 24, height: 24 },
        contentSize,
        displayArea,
        side: "right",
        offset,
      }),
    ).toBe("left");
  });

  it("keeps the requested side when it has exactly the required space", () => {
    expect(
      resolveActualSide({
        triggerRect: { x: 0, y: 232, width: 24, height: 24 },
        contentSize: { width: 50, height: 50 },
        displayArea: { x: 0, y: 0, width: 320, height: 320 },
        side: "bottom",
        offset: 6,
      }),
    ).toBe("bottom");
  });
});
