import { describe, expect, it } from "vitest";
import {
  SETTINGS_DETAIL_MAX_WIDTH,
  settingsDetailColumnLayout,
  settingsDetailScrollLayout,
} from "./settings-detail-layout";

describe("settings detail layout", () => {
  it("fills the detail pane and centers the reading column", () => {
    expect(settingsDetailScrollLayout()).toEqual({
      width: "100%",
      alignItems: "center",
    });
    expect(settingsDetailColumnLayout()).toEqual({
      width: "100%",
      maxWidth: SETTINGS_DETAIL_MAX_WIDTH,
      alignSelf: "center",
    });
    expect(SETTINGS_DETAIL_MAX_WIDTH).toBe(1040);
  });
});
