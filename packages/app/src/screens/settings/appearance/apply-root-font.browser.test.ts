import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lightTheme } from "@/styles/theme";
import { applyRootUiFont } from "./apply-root-font.web";

const elements: HTMLElement[] = [];
let previousUi = "";
let previousDisplay = "";
let previousRule: string | null = null;

beforeEach(() => {
  previousUi = document.documentElement.style.getPropertyValue("--openkals-ui-font");
  previousDisplay = document.documentElement.style.getPropertyValue("--openkals-display-font");
  previousRule = document.getElementById("openkals-ui-font")?.textContent ?? null;
});

afterEach(() => {
  for (const element of elements.splice(0)) element.remove();
  document.documentElement.style.setProperty("--openkals-ui-font", previousUi);
  document.documentElement.style.setProperty("--openkals-display-font", previousDisplay);
  const style = document.getElementById("openkals-ui-font");
  if (style && previousRule !== null) style.textContent = previousRule;
  else style?.remove();
});

function textFixture(rootId: "root" | "overlay-root") {
  const root = document.createElement("div");
  root.id = rootId;
  const body = document.createElement("span");
  body.className = "font-fixture-text";
  body.textContent = "Interface text";
  const heading = document.createElement("h1");
  heading.dataset.pdisplay = "true";
  heading.className = "font-fixture-text";
  heading.textContent = "Brand heading";
  const uiHeading = document.createElement("h1");
  uiHeading.className = "font-fixture-wiki-heading";
  uiHeading.textContent = "Wiki";
  const input = document.createElement("textarea");
  input.className = "font-fixture-text";
  input.placeholder = "Message the agent";
  const tooltip = document.createElement("span");
  tooltip.className = "font-fixture-text";
  tooltip.setAttribute("role", "tooltip");
  tooltip.textContent = "Change model";
  const button = document.createElement("button");
  button.className = "font-fixture-text";
  button.textContent = "Open Game Plan";
  const code = document.createElement("div");
  code.dataset.pmono = "true";
  code.className = "font-fixture-code";
  const codeChild = document.createElement("span");
  codeChild.className = "font-fixture-code";
  codeChild.textContent = "const preserved = true";
  code.append(codeChild);
  root.append(body, heading, uiHeading, input, tooltip, button, code);
  document.body.append(root);
  elements.push(root);
  const stampedFonts = document.createElement("style");
  stampedFonts.textContent =
    '.font-fixture-text {font-family:"Instrument Sans";} .font-fixture-wiki-heading {font-family:Georgia, serif;} .font-fixture-code {font-family:"IBM Plex Mono";}';
  document.head.append(stampedFonts);
  elements.push(stampedFonts);
  return { body, heading, uiHeading, input, tooltip, button, code, codeChild };
}

describe("root interface font enforcement in Chromium", () => {
  it.each(["root", "overlay-root"] as const)(
    "keeps unmarked Wiki headings, inputs, buttons and tooltip text on App font in %s",
    (rootId) => {
      const fixture = textFixture(rootId);
      const interfaceElements = [fixture.uiHeading, fixture.input, fixture.tooltip, fixture.button];
      expect(fixture.uiHeading.hasAttribute("data-pdisplay")).toBe(false);
      for (const family of ["system-ui, sans-serif", "Arial, sans-serif"]) {
        applyRootUiFont(family, lightTheme.fontFamily.display);
        for (const element of interfaceElements) {
          expect(getComputedStyle(element).fontFamily).toBe(family);
        }
        expect(getComputedStyle(fixture.heading).fontFamily).toBe("Georgia, serif");
        expect(getComputedStyle(fixture.codeChild).fontFamily).toBe('"IBM Plex Mono"');
      }
    },
  );
  it.each(["root", "overlay-root"] as const)(
    "uses the prototype defaults in %s while preserving code surfaces",
    (rootId) => {
      const fixture = textFixture(rootId);
      applyRootUiFont(lightTheme.fontFamily.ui, lightTheme.fontFamily.display);
      expect(getComputedStyle(fixture.body).fontFamily).toBe("system-ui, sans-serif");
      expect(getComputedStyle(fixture.heading).fontFamily).toBe("Georgia, serif");
      expect(document.documentElement.style.getPropertyValue("--openkals-display-font")).toBe(
        lightTheme.fontFamily.display,
      );
      expect(getComputedStyle(fixture.code).fontFamily).toBe('"IBM Plex Mono"');
      expect(getComputedStyle(fixture.codeChild).fontFamily).toBe('"IBM Plex Mono"');
    },
  );

  it("keeps explicit App font overrides and repeated applies scoped to interface text", () => {
    const fixture = textFixture("root");
    applyRootUiFont('"Instrument Sans", sans-serif', lightTheme.fontFamily.display);
    expect(getComputedStyle(fixture.body).fontFamily).toBe('"Instrument Sans", sans-serif');
    expect(getComputedStyle(fixture.heading).fontFamily).toBe("Georgia, serif");
    applyRootUiFont("system-ui, sans-serif", lightTheme.fontFamily.display);
    expect(getComputedStyle(fixture.body).fontFamily).toBe("system-ui, sans-serif");
    expect(getComputedStyle(fixture.codeChild).fontFamily).toBe('"IBM Plex Mono"');
    expect(document.querySelectorAll("#openkals-ui-font")).toHaveLength(1);
  });

  it("uses a supplied common display token for headings without replacing UI or code", () => {
    const fixture = textFixture("root");
    applyRootUiFont("Arial, sans-serif", "Palatino, serif");
    expect(getComputedStyle(fixture.heading).fontFamily).toBe("Palatino, serif");
    expect(getComputedStyle(fixture.body).fontFamily).toBe("Arial, sans-serif");
    expect(getComputedStyle(fixture.codeChild).fontFamily).toBe('"IBM Plex Mono"');
  });
});
