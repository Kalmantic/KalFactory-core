// Apply the interface (UI) font app-wide on web.
//
// react-native-web stamps a hardcoded default font onto every text element, so a
// plain `body { font-family }` never cascades in — the element already has its own
// font. Instead we inject ONE rule that points all text at a CSS variable and set
// that variable live. The selector is high-specificity (1,2,0) so it deterministically
// beats both RN-web's base font and Unistyles' generated classes (0,1,0) — no reliance
// on stylesheet order. Code/diff/terminal surfaces carry `data-pmono` (and have their
// subtree excluded via `:not([data-pmono] *)`) so they keep their monospace font.
// `data-pdisplay` keeps display headings independent from interface-font overrides.
const STYLE_ID = "openkals-ui-font";
const RULE = [
  ":is(#root, #overlay-root) *:not([data-pmono]):not([data-pmono] *):not([data-pdisplay]):not([data-pdisplay] *){font-family:var(--openkals-ui-font);}",
  ":is(#root, #overlay-root) [data-pdisplay]{font-family:var(--openkals-display-font);}",
].join("");

export function applyRootUiFont(uiFontStack: string, displayFontStack: string): void {
  if (typeof document === "undefined") return;
  // Strip anything that could break out of the CSS value; commas/quotes/spaces in a
  // font stack are fine.
  const value = uiFontStack
    .replace(/[<>{}();]/g, "")
    .replace(/[\r\n]/g, " ")
    .trim();
  if (value.length === 0) return;

  document.documentElement.style.setProperty("--openkals-ui-font", value);
  document.documentElement.style.setProperty(
    "--openkals-display-font",
    displayFontStack
      .replace(/[<>{}();]/g, "")
      .replace(/[\r\n]/g, " ")
      .trim(),
  );

  // The rule itself is static (references the variable); inject it once.
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = RULE;
}
