import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { applyRootUiFont } from "@/screens/settings/appearance/apply-root-font.web";
import { lightTheme } from "@/styles/theme";
import { ComposerTextSurface } from "./composer-text-surface";

const selectedTheme = {
  ...lightTheme,
  fontFamily: {
    ...lightTheme.fontFamily,
    ui: "Arial, sans-serif",
    mono: '"Courier New", monospace',
  },
};
const geometry = { minHeight: 56, fontSize: selectedTheme.fontSize.base, lineHeight: 20 };
const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];
const fixtureStyles: HTMLStyleElement[] = [];
let previousUi = "";
let previousDisplay = "";
let previousRule: string | null = null;

function ignore() {}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  previousUi = document.documentElement.style.getPropertyValue("--openkals-ui-font");
  previousDisplay = document.documentElement.style.getPropertyValue("--openkals-display-font");
  previousRule = document.getElementById("openkals-ui-font")?.textContent ?? null;
  applyRootUiFont(selectedTheme.fontFamily.ui, selectedTheme.fontFamily.display);
});

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  for (const style of fixtureStyles.splice(0)) style.remove();
  document.documentElement.style.setProperty("--openkals-ui-font", previousUi);
  document.documentElement.style.setProperty("--openkals-display-font", previousDisplay);
  const rule = document.getElementById("openkals-ui-font");
  if (rule && previousRule !== null) rule.textContent = previousRule;
  else rule?.remove();
  vi.unstubAllGlobals();
});

function mount(readOnly: boolean) {
  const container = document.createElement("div");
  container.id = "root";
  container.className = "composer-font-fixture";
  container.style.setProperty("--fixture-ui-family", selectedTheme.fontFamily.ui);
  container.style.setProperty("--fixture-code-family", selectedTheme.fontFamily.mono);
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });

  // Browser Vitest substitutes Unistyles with plain styles. An inline font-family
  // would defeat the real root rule and conceal this bug. Model its lower-priority
  // tracked font declarations in CSS, while rendering the real composer surface.
  // This proves the marker/cascade boundary, not the production Unistyles compiler.
  const style = document.createElement("style");
  style.textContent = `
    .composer-font-fixture [data-font-mode="chat"] :is(textarea,[data-testid="composer-readonly-content"]){font-family:var(--fixture-ui-family)}
    .composer-font-fixture [data-font-mode="terminal"] :is(textarea,[data-testid="composer-readonly-content"]){font-family:var(--fixture-code-family)}
  `;
  document.head.appendChild(style);
  fixtureStyles.push(style);
  const textInputRef = React.createRef<EditingTextInputHandle>();
  const render = (isMonospace: boolean) => {
    act(() => {
      root.render(
        <div data-font-mode={isMonospace ? "terminal" : "chat"}>
          <ComposerTextSurface
            isMonospace={isMonospace}
            readOnly={readOnly}
            value="Font boundary sample"
            textInputRef={textInputRef}
            textInputStyle={geometry}
            readOnlyTextStyle={geometry}
            placeholder="Message"
            accessibilityLabel="Composer font sample"
            onChangeText={ignore}
            onFocus={ignore}
            onBlur={ignore}
            editable={!readOnly}
            scrollEnabled
            autoFocus={false}
            onContentSizeChange={ignore}
            onKeyPress={undefined}
            onSelectionChange={ignore}
            onPasteImages={undefined}
            onPasteError={ignore}
            focusHintEligible={false}
            focusInputKeys={null}
            focusHintLabel=""
          />
        </div>,
      );
    });
  };
  const text = () => {
    const target = container.querySelector(
      readOnly ? '[data-testid="composer-readonly-content"]' : "textarea",
    );
    if (!(target instanceof HTMLElement)) throw new Error("Composer text surface did not render");
    return target;
  };
  return { container, render, text };
}

describe("composer App/Code font cascade", () => {
  it.each([false, true])(
    "keeps chat interface and terminal code fonts separate (readOnly=%s)",
    (readOnly) => {
      const fixture = mount(readOnly);
      fixture.render(false);
      const initial = fixture.text();
      expect(getComputedStyle(initial).fontFamily).toBe(selectedTheme.fontFamily.ui);
      expect(initial.hasAttribute("data-pmono")).toBe(false);
      expect(initial instanceof HTMLTextAreaElement).toBe(!readOnly);

      fixture.render(true);
      const terminal = fixture.text();
      expect(getComputedStyle(terminal).fontFamily).toBe(selectedTheme.fontFamily.mono);
      expect(terminal.hasAttribute("data-pmono")).toBe(true);
      expect(terminal).toBe(initial);

      fixture.render(false);
      expect(getComputedStyle(fixture.text()).fontFamily).toBe(selectedTheme.fontFamily.ui);
      expect(fixture.text().hasAttribute("data-pmono")).toBe(false);
      expect(fixture.text()).toBe(initial);
      if (initial instanceof HTMLTextAreaElement)
        expect(initial.value).toBe("Font boundary sample");
      else expect(initial.textContent).toBe("Font boundary sample");
    },
  );
});
