/**
 * @vitest-environment jsdom
 */
import React, { act, useCallback, useImperativeHandle, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppearanceSection } from "./appearance-section";

const state = vi.hoisted(() => ({
  settings: {
    theme: "auto",
    autoExpandReasoning: false,
    toolCallDetailLevel: "overview",
    chatOutlineEnabled: false,
    uiFontFamily: "",
    monoFontFamily: "",
    uiBaseFontSize: 15,
    codeFontSize: 12,
    syntaxTheme: "one",
  },
  updateSettings: vi.fn((_updates: unknown): Promise<void> => Promise.resolve()),
  committedTheme: "auto" as string,
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: state.settings,
    updateSettings: state.updateSettings,
    getCommittedSettings: () => ({ ...state.settings, theme: state.committedTheme }),
  }),
  sanitizeFontFamily: (value: string) => value.trim(),
}));

vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: React.forwardRef(
    (
      {
        initialValue,
        onChangeText,
        onBlur,
        onSubmitEditing,
        accessibilityLabel,
      }: {
        initialValue: string;
        onChangeText: (value: string) => void;
        onBlur: () => void;
        onSubmitEditing: () => void;
        accessibilityLabel: string;
      },
      ref: React.Ref<{ replaceText: (value: string) => void }>,
    ) => {
      const [text, setText] = useState(initialValue);
      useImperativeHandle(ref, () => ({ replaceText: setText }));
      const handleChange = useCallback(
        (event: React.ChangeEvent<HTMLInputElement>) => {
          setText(event.target.value);
          onChangeText(event.target.value);
        },
        [onChangeText],
      );
      const handleKeyDown = useCallback(
        (event: React.KeyboardEvent<HTMLInputElement>) => {
          if (event.key === "Enter") onSubmitEditing();
        },
        [onSubmitEditing],
      );
      return (
        <input
          aria-label={accessibilityLabel}
          value={text}
          onChange={handleChange}
          onBlur={onBlur}
          onKeyDown={handleKeyDown}
        />
      );
    },
  ),
}));

vi.mock("react-native", () => ({
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: () => new Proxy({}, { get: () => ({ color: "#888" }) }),
  },
  withUnistyles: (component: unknown) => component,
}));

vi.mock("lucide-react-native", () => ({
  ChevronDown: () => null,
  Monitor: () => null,
  Moon: () => null,
  Sun: () => null,
}));

vi.mock("@openkals/highlight", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@openkals/highlight")>()),
  SYNTAX_THEME_OPTIONS: [],
}));
vi.mock("@/styles/theme", () => ({
  DEFAULT_MONO_FONT_STACK: "monospace",
  DEFAULT_UI_FONT_STACK: "normal",
  DEFAULT_THEME_FAMILY: { name: "Quiet Factory" },
  ICON_SIZE: { sm: 16, md: 20 },
  THEME_OPTIONS: [
    { name: "auto", family: "Quiet Factory" },
    { name: "dark", family: "Quiet Factory" },
  ],
  THEME_SWATCHES: {},
}));
vi.mock("@/styles/settings", () => ({ settingsStyles: {} }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => true }));
vi.mock("@/constants/platform", () => ({ isNative: true }));
vi.mock("@/screens/settings/settings-section", () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/screens/settings/appearance/appearance-preview", () => ({
  AppearancePreview: () => null,
}));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Wrapper = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: Wrapper,
    DropdownMenuContent: Wrapper,
    DropdownMenuGroup: Wrapper,
    DropdownMenuItem: ({
      children,
      onSelect,
    }: {
      children?: React.ReactNode;
      onSelect?: () => void;
    }) => (
      <button type="button" onClick={onSelect}>
        {children}
      </button>
    ),
    DropdownMenuSeparator: () => null,
    DropdownMenuTrigger: ({
      children,
      disabled,
    }: {
      children?: React.ReactNode;
      disabled?: boolean;
    }) => (
      <button type="button" disabled={disabled}>
        {children}
      </button>
    ),
  };
});
vi.mock("@/components/ui/alert", () => ({
  Alert: ({
    children,
    description,
    testID,
  }: {
    children?: React.ReactNode;
    description?: React.ReactNode;
    testID?: string;
  }) => (
    <div data-testid={testID}>
      {description}
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: { children?: React.ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));

let container: HTMLDivElement;
let root: Root;

function input(label: string): HTMLInputElement {
  const element = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!element) throw new Error(`Missing input: ${label}`);
  return element;
}

function change(element: HTMLInputElement, value: string) {
  act(() => {
    fireEvent.change(element, { target: { value } });
  });
}

describe("Appearance size-draft section lifecycle", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    state.settings.theme = "auto";
    state.settings.uiBaseFontSize = 15;
    state.settings.codeFontSize = 12;
    state.committedTheme = "auto";
    state.updateSettings.mockReset();
    state.updateSettings.mockImplementation(() => Promise.resolve());
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root.render(<AppearanceSection />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("persists both unblurred size drafts in one update when the section exits", () => {
    change(input("settings.appearance.fonts.baseSizeAccessibility"), "19");
    change(input("settings.appearance.fonts.codeSizeAccessibility"), "18");
    expect(state.updateSettings).not.toHaveBeenCalled();

    act(() => root.unmount());

    expect(state.updateSettings).toHaveBeenCalledExactlyOnceWith({
      uiBaseFontSize: 19,
      codeFontSize: 18,
    });
  });

  it("does not write a size again on exit after blur committed it", () => {
    const size = input("settings.appearance.fonts.baseSizeAccessibility");
    change(size, "19");
    act(() => size.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(state.updateSettings).toHaveBeenCalledExactlyOnceWith({ uiBaseFontSize: 19 });

    act(() => root.unmount());

    expect(state.updateSettings).toHaveBeenCalledTimes(1);
  });

  it("resets an empty size field to its saved value on blur", () => {
    const size = input("settings.appearance.fonts.baseSizeAccessibility");
    change(size, "");
    act(() => size.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));

    expect(size.value).toBe("15");
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("keeps Code editable while a failed Size save restores only Size and offers retry", async () => {
    let rejectWrite: ((error: Error) => void) | undefined;
    state.updateSettings.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectWrite = reject;
        }),
    );
    const size = input("settings.appearance.fonts.baseSizeAccessibility");
    const code = input("settings.appearance.fonts.codeSizeAccessibility");
    change(size, "19");
    act(() => size.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    change(code, "18");
    act(() => code.focus());
    expect(state.updateSettings).toHaveBeenCalledExactlyOnceWith({ uiBaseFontSize: 19 });
    expect(
      container.querySelector('[data-testid="appearance-size-saving-status"]')?.textContent,
    ).toBe("settings.appearance.fonts.saving");
    expect(
      container.querySelector('[data-testid="appearance-code-size-saving-status"]')?.textContent,
    ).toBe("");

    await act(async () => rejectWrite?.(new Error("storage full")));
    expect(size.value).toBe("15");
    expect(code.value).toBe("18");
    expect(document.activeElement).toBe(code);
    expect(
      container.querySelector('[data-testid="appearance-size-saving-status"]')?.textContent,
    ).toBe("");
    const error = container.querySelector('[data-testid="appearance-size-save-error"]');
    expect(error?.textContent).toContain('"size":19');
    change(size, "15x");
    expect(container.querySelector('[data-testid="appearance-size-save-error"]')).not.toBeNull();
    const retry = Array.from(error?.querySelectorAll("button") ?? []).find((button) =>
      button.textContent?.includes("common.actions.retry"),
    );
    if (!retry) throw new Error("Missing Size retry");

    await act(async () => retry.click());
    expect(state.updateSettings).toHaveBeenNthCalledWith(2, { uiBaseFontSize: 19 });
    expect(size.value).toBe("19");
    expect(code.value).toBe("18");
    expect(container.querySelector('[data-testid="appearance-size-save-error"]')).toBeNull();
  });

  it("keeps a failed Code attempt visible until dismissed without replaying it on exit", async () => {
    state.updateSettings.mockRejectedValueOnce(new Error("storage full"));
    const code = input("settings.appearance.fonts.codeSizeAccessibility");
    change(code, "18");
    await act(async () => code.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(code.value).toBe("12");
    const error = container.querySelector('[data-testid="appearance-code-size-save-error"]');
    expect(error?.textContent).toContain('"size":18');
    const dismiss = Array.from(error?.querySelectorAll("button") ?? []).find((button) =>
      button.textContent?.includes("common.actions.dismiss"),
    );
    if (!dismiss) throw new Error("Missing Code dismiss");
    act(() => dismiss.click());
    expect(container.querySelector('[data-testid="appearance-code-size-save-error"]')).toBeNull();
    act(() => root.unmount());
    expect(state.updateSettings).toHaveBeenCalledTimes(1);
  });

  it("does not roll back a newer Size edit when an older save rejects", async () => {
    let rejectWrite: ((error: Error) => void) | undefined;
    state.updateSettings.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectWrite = reject;
        }),
    );
    const size = input("settings.appearance.fonts.baseSizeAccessibility");
    change(size, "19");
    act(() => size.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    change(size, "20");
    expect(
      container.querySelector('[data-testid="appearance-size-saving-status"]')?.textContent,
    ).toBe("");

    await act(async () => rejectWrite?.(new Error("old storage write failed")));
    expect(size.value).toBe("20");
    expect(container.querySelector('[data-testid="appearance-size-save-error"]')).toBeNull();
    act(() => root.unmount());
    expect(state.updateSettings).toHaveBeenNthCalledWith(2, { uiBaseFontSize: 20 });
  });

  it("retires a failed Size retry after an external saved Size change", async () => {
    state.updateSettings.mockRejectedValueOnce(new Error("storage full"));
    const size = input("settings.appearance.fonts.baseSizeAccessibility");
    change(size, "19");
    await act(async () => size.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(container.querySelector('[data-testid="appearance-size-save-error"]')).not.toBeNull();

    act(() => {
      state.settings.uiBaseFontSize = 21;
      root.render(<AppearanceSection />);
    });
    expect(size.value).toBe("21");
    expect(container.querySelector('[data-testid="appearance-size-save-error"]')).toBeNull();
    expect(state.updateSettings).toHaveBeenCalledTimes(1);
  });

  it("shows a rejected write after StrictMode effect replay", async () => {
    act(() => root.unmount());
    root = createRoot(container);
    act(() =>
      root.render(
        <React.StrictMode>
          <AppearanceSection />
        </React.StrictMode>,
      ),
    );
    state.updateSettings.mockRejectedValueOnce(new Error("storage full"));
    const size = input("settings.appearance.fonts.baseSizeAccessibility");
    change(size, "19");
    await act(async () => size.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(size.value).toBe("15");
    expect(container.querySelector('[data-testid="appearance-size-save-error"]')).not.toBeNull();
  });

  it("shows theme save progress and rejects duplicate choices until the write settles", async () => {
    let finishWrite: (() => void) | undefined;
    state.updateSettings.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        }),
    );
    const dark = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("settings.appearance.theme.options.dark"),
    );
    if (!dark) throw new Error("Missing Dark theme option");
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing theme trigger");

    act(() => dark.click());
    expect(state.updateSettings).toHaveBeenCalledExactlyOnceWith({ theme: "dark" });
    expect(container.textContent).toContain("settings.appearance.theme.saving");
    expect(trigger.disabled).toBe(true);
    act(() => dark.click());
    expect(state.updateSettings).toHaveBeenCalledTimes(1);

    await act(async () => finishWrite?.());
    expect(container.textContent).not.toContain("settings.appearance.theme.saving");
    expect(trigger.disabled).toBe(false);
  });

  it("shows a failed choice after an external theme commits, then retires the error permanently", async () => {
    let rejectWrite: ((error: Error) => void) | undefined;
    state.updateSettings.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectWrite = reject;
        }),
    );
    const dark = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("settings.appearance.theme.options.dark"),
    );
    if (!dark) throw new Error("Missing Dark theme option");

    act(() => dark.click());
    // The cache commits Neutral before the batched subscription rerenders Appearance.
    state.committedTheme = "neutral";
    await act(async () => rejectWrite?.(new Error("storage rejected Dark")));
    expect(container.querySelector('[data-testid="appearance-theme-save-error"]')).not.toBeNull();

    act(() => {
      state.settings.theme = "neutral";
      root.render(<AppearanceSection />);
    });
    expect(container.querySelector('[data-testid="appearance-theme-save-error"]')).not.toBeNull();

    act(() => {
      state.settings.theme = "midnight";
      state.committedTheme = "midnight";
      root.render(<AppearanceSection />);
    });
    expect(container.querySelector('[data-testid="appearance-theme-save-error"]')).toBeNull();
    act(() => {
      state.settings.theme = "neutral";
      root.render(<AppearanceSection />);
    });
    expect(container.querySelector('[data-testid="appearance-theme-save-error"]')).toBeNull();
  });
});
