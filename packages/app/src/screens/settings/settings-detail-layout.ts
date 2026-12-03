// Wide enough that a desktop window is used, not left as two empty margins; narrow enough that a
// row's label and its control stay within one glance.
export const SETTINGS_DETAIL_MAX_WIDTH = 1040;

/** Scroll content fills the detail pane so the column can center inside it. */
export function settingsDetailScrollLayout(): {
  width: "100%";
  alignItems: "center";
} {
  return { width: "100%", alignItems: "center" };
}

/** Reading column. Width 100% fills a narrow pane; maxWidth stops a wide pane stretching the text. */
export function settingsDetailColumnLayout(): {
  width: "100%";
  maxWidth: number;
  alignSelf: "center";
} {
  return {
    width: "100%",
    maxWidth: SETTINGS_DETAIL_MAX_WIDTH,
    alignSelf: "center",
  };
}
