/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACP_PROVIDER_CATALOG } from "@/data/acp-provider-catalog";
import { en } from "@/i18n/resources/en";

const { installed, openExternal } = vi.hoisted(() => ({
  installed: { entries: [] as { provider: string }[] },
  openExternal: vi.fn(),
}));

interface NativeProps {
  children?: React.ReactNode;
  testID?: string;
  accessibilityRole?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress?: () => void;
}

vi.mock("react-native", () => ({
  View: ({ children, testID }: NativeProps) => <div data-testid={testID}>{children}</div>,
  Text: ({ children, accessibilityRole }: NativeProps) => (
    <span role={accessibilityRole === "header" ? "heading" : undefined}>{children}</span>
  ),
  Pressable: ({ children, onPress, accessibilityRole, accessibilityLabel }: NativeProps) => (
    <button
      type="button"
      role={accessibilityRole}
      aria-label={accessibilityLabel}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, disabled, onPress, testID }: NativeProps) => (
    <button type="button" disabled={disabled} onClick={onPress} data-testid={testID}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: ({
    initialValue,
    onChangeText,
    testID,
    accessibilityLabel,
  }: {
    initialValue: string;
    onChangeText: (value: string) => void;
    testID: string;
    accessibilityLabel: string;
  }) => {
    const handleInput = React.useCallback(
      (event: React.FormEvent<HTMLInputElement>) => onChangeText(event.currentTarget.value),
      [onChangeText],
    );
    return (
      <input
        defaultValue={initialValue}
        data-testid={testID}
        aria-label={accessibilityLabel}
        onInput={handleInput}
      />
    );
  },
}));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: installed.entries }),
}));
vi.mock("@/utils/open-external-url", () => ({
  openExternalUrl: openExternal,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => {
      let value: unknown = en;
      for (const part of key.split(".")) value = (value as Record<string, unknown>)[part];
      return String(value).replace(/\{\{(\w+)\}\}/g, (_, name: string) => values?.[name] ?? "");
    },
  }),
}));

import { ProviderCatalogList } from "./provider-catalog-list";

describe("ProviderCatalogList", () => {
  let root: Root;
  let container: HTMLDivElement;
  const onInstall = vi.fn();
  const render = (installingProviderId: string | null = null) =>
    act(() => {
      root.render(
        <ProviderCatalogList
          serverId="selected-host"
          installingProviderId={installingProviderId}
          onInstall={onInstall}
        />,
      );
    });
  const rows = () =>
    Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid^="provider-catalog-row-"]'),
    ).map((row) => row.dataset.testid?.replace("provider-catalog-row-", ""));
  const headings = () =>
    Array.from(container.querySelectorAll('[role="heading"]')).map((node) => node.textContent);
  const search = (value: string) => {
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="provider-catalog-search"]',
    )!;
    act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    installed.entries = [];
    openExternal.mockReset();
    onInstall.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("renders accessible groups and platform rows before popular and other agents", () => {
    render();
    expect(headings()).toEqual(["Coding platforms", "Popular agents", "More providers"]);
    expect(rows().slice(0, 5)).toEqual([
      "factory-droid",
      "devin",
      "humanlayer",
      "muse-code",
      "cursor",
    ]);
    expect(rows()).toHaveLength(ACP_PROVIDER_CATALOG.length + 2);
    expect(new Set(rows()).size).toBe(rows().length);
  });

  it("filters installed providers and searches across groups without leaving empty headings", () => {
    installed.entries = [{ provider: "factory-droid" }];
    render();
    expect(rows()).not.toContain("factory-droid");
    search("  CURSOR  ");
    expect(rows()).toEqual(["cursor"]);
    expect(headings()).toEqual(["Popular agents"]);
    search("agoragentic-acp");
    expect(rows()).toEqual(["agoragentic-acp"]);
    expect(headings()).toEqual(["More providers"]);
    search("no-such-provider-qa");
    expect(rows()).toEqual([]);
    expect(headings()).toEqual([]);
    expect(container.textContent).toContain("No providers found");
    search("");
    expect(headings()).toHaveLength(3);
    expect(rows()).not.toContain("factory-droid");
  });

  it("passes the exact selected ACP entry once and keeps the pending row disabled", () => {
    render("cursor");
    const pending = container.querySelector<HTMLButtonElement>(
      '[data-testid="install-provider-cursor"]',
    )!;
    expect(pending.disabled).toBe(true);
    expect(pending.textContent).toBe("Adding");
    act(() => pending.click());
    expect(onInstall).not.toHaveBeenCalled();
    search("Factory Droid");
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="install-provider-factory-droid"]')!
        .click(),
    );
    expect(onInstall).toHaveBeenCalledTimes(1);
    expect(onInstall.mock.calls[0][0]).toBe(
      ACP_PROVIDER_CATALOG.find((entry) => entry.id === "factory-droid"),
    );
  });

  it.each([
    ["humanlayer", "HumanLayer", "https://www.humanlayer.dev/"],
    ["muse-code", "Muse Code", "https://dev.meta.ai/lp/muse-code"],
  ])("offers %s as a learn-more link without an ACP Add action", (id, title, url) => {
    render();
    search(title);
    expect(rows()).toEqual([id]);
    const row = container.querySelector<HTMLElement>(`[data-testid="provider-catalog-row-${id}"]`)!;
    expect(row.querySelector('[data-testid^="install-provider-"]')).toBeNull();
    const link = row.querySelector<HTMLButtonElement>(`[aria-label="Learn more about ${title}"]`)!;
    expect(link.textContent).toBe("Learn more");
    expect(openExternal).not.toHaveBeenCalled();
    act(() => link.click());
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
    expect(onInstall).not.toHaveBeenCalled();
  });

  it("removes a newly installed row without changing the other platform actions", () => {
    render();
    installed.entries = [{ provider: "devin" }];
    render();
    expect(rows()).not.toContain("devin");
    expect(rows().slice(0, 3)).toEqual(["factory-droid", "humanlayer", "muse-code"]);
    expect(
      container.querySelector('[data-testid="install-provider-factory-droid"]'),
    ).not.toBeNull();
  });
});
