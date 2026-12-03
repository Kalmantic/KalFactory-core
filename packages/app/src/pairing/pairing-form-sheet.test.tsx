/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PairingAdapter } from "./pairing-form-model";

const { inputState } = vi.hoisted(() => ({
  inputState: {
    latestProps: null as Record<string, unknown> | null,
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/components/adaptive-modal-sheet", async () => {
  const ReactModule = await import("react");
  const AdaptiveModalSheet = ({
    visible,
    children,
    footer,
  }: {
    visible: boolean;
    children?: React.ReactNode;
    footer?: React.ReactNode;
  }) => (visible ? ReactModule.createElement("div", null, children, footer) : null);
  const AdaptiveTextInput = ReactModule.forwardRef<HTMLInputElement, Record<string, unknown>>(
    (props, ref) => {
      const inputRef = ReactModule.useRef<HTMLInputElement | null>(null);
      const previousResetKey = ReactModule.useRef(props.resetKey);
      inputState.latestProps = props;
      ReactModule.useEffect(() => {
        if (props.resetKey === previousResetKey.current) return;
        previousResetKey.current = props.resetKey;
        const input = inputRef.current;
        if (!input) return;
        input.value = String(props.initialValue ?? "");
        input.setSelectionRange(input.value.length, input.value.length);
      }, [inputRef, previousResetKey, props.initialValue, props.resetKey]);
      return ReactModule.createElement("input", {
        ref: (node: HTMLInputElement | null) => {
          inputRef.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        },
        defaultValue: props.initialValue ?? "",
        "data-testid": props.testID,
        onInput: (event: { currentTarget: { value: string } }) =>
          (props.onChangeText as ((value: string) => void) | undefined)?.(
            event.currentTarget.value,
          ),
      });
    },
  );
  return { AdaptiveModalSheet, AdaptiveTextInput };
});

vi.mock("@/components/ui/button", async () => {
  const ReactModule = await import("react");
  return {
    Button: ({
      children,
      onPress,
      testID,
    }: {
      children?: React.ReactNode;
      onPress?: () => void;
      testID?: string;
    }) =>
      ReactModule.createElement(
        "button",
        { type: "button", "data-testid": testID, onClick: onPress },
        children,
      ),
  };
});

const adapter: PairingAdapter = {
  decode: vi.fn(),
  probe: vi.fn(),
  trust: vi.fn(),
  save: vi.fn(),
  relayOrigin: vi.fn(),
};

import { PairingFormSheet } from "./pairing-form-sheet";

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  inputState.latestProps = null;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe("PairingFormSheet input lifecycle", () => {
  it("does not reset the URL input or caret on every typed character", () => {
    act(() => {
      root?.render(<PairingFormSheet visible adapter={adapter} onClose={vi.fn()} />);
    });
    const input = container?.querySelector<HTMLInputElement>('[data-testid="pair-device-link"]');
    expect(input).not.toBeNull();
    if (!input) return;

    input.focus();
    input.value = "h";
    input.setSelectionRange(1, 1);
    act(() => {
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(inputState.latestProps?.resetKey).toBeUndefined();
    expect(container?.querySelector('[data-testid="pair-device-link"]')).toBe(input);
    expect(input.value).toBe("h");
    expect(input.selectionStart).toBe(1);
  });
});
