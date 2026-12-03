import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  QUIET_FACTORY_FONTS,
  quietFactoryDisplayFontStack,
  quietFactoryMonoFontStack,
  quietFactoryUiFontStack,
} from "./quiet-factory-fonts";

describe("quiet factory fonts", () => {
  it("names the SIL Open Font License families", () => {
    expect(QUIET_FACTORY_FONTS).toEqual({
      ui: "Instrument Sans",
      mono: "IBM Plex Mono",
      display: "Young Serif",
    });
  });

  it("uses the Wiki prototype's exact web defaults without changing bundled aliases", () => {
    expect(quietFactoryUiFontStack("web")).toBe("system-ui, sans-serif");
    expect(quietFactoryDisplayFontStack("web")).toBe("Georgia, serif");
  });

  it.each([
    ["ios", "System", "Georgia"],
    ["android", "sans-serif", "serif"],
    ["windows", "sans-serif", "serif"],
  ])("uses platform-native interface and display defaults on %s", (os, ui, display) => {
    expect(quietFactoryUiFontStack(os)).toBe(ui);
    expect(quietFactoryDisplayFontStack(os)).toBe(display);
  });

  it("keeps the existing independent code font and fallbacks", () => {
    expect(quietFactoryMonoFontStack("web")).toContain("IBM Plex Mono");
    expect(quietFactoryMonoFontStack("web")).toContain("ui-monospace");
    expect(quietFactoryMonoFontStack("ios")).toBe("IBM Plex Mono");
    expect(quietFactoryMonoFontStack("android")).toBe("IBM Plex Mono");
  });

  it("packages each family with its SIL Open Font License text", () => {
    const fontDir = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../assets/fonts/quiet-factory",
    );
    for (const file of [
      "InstrumentSans-Variable.ttf",
      "IBMPlexMono-Regular.ttf",
      "YoungSerif-Regular.ttf",
      "OFL-InstrumentSans.txt",
      "OFL-IBMPlexMono.txt",
      "OFL-YoungSerif.txt",
    ]) {
      expect(statSync(resolve(fontDir, file)).size).toBeGreaterThan(100);
    }
    expect(readFileSync(resolve(fontDir, "OFL-InstrumentSans.txt"), "utf8")).toContain(
      "SIL Open Font License",
    );
  });
});
