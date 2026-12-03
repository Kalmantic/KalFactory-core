/**
 * @vitest-environment jsdom
 */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsSection } from "./settings-section";

vi.mock("react-native", () => ({
  View: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Text: ({
    children,
    style,
  }: {
    children: React.ReactNode;
    style?: Record<string, unknown> | Record<string, unknown>[];
  }) => {
    const mergedStyle = Object.assign({}, ...(Array.isArray(style) ? style : [style]));
    return React.createElement("span", { style: mergedStyle }, children);
  },
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
}));

vi.mock("@/styles/settings", () => ({
  settingsStyles: {
    section: {},
    sectionHeaderTitle: { fontSize: 12 },
  },
}));

const appearanceTitleStyle = { fontSize: 16 };

describe("SettingsSection title styling", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("preserves the default title size for other sections while allowing a local override", () => {
    vi.stubGlobal("React", React);
    document.body.innerHTML = renderToStaticMarkup(
      <>
        <SettingsSection title="General">General body</SettingsSection>
        <SettingsSection title="Appearance" titleTextStyle={appearanceTitleStyle}>
          Appearance body
        </SettingsSection>
      </>,
    );

    const general = [...document.querySelectorAll("span")].find(
      (element) => element.textContent === "General",
    );
    const appearance = [...document.querySelectorAll("span")].find(
      (element) => element.textContent === "Appearance",
    );
    expect(general).toBeInstanceOf(HTMLElement);
    expect(appearance).toBeInstanceOf(HTMLElement);
    expect(getComputedStyle(general!).fontSize).toBe("12px");
    expect(getComputedStyle(appearance!).fontSize).toBe("16px");
  });
});
