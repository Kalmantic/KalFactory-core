import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const REPOSITORY_ICON_SHA256 = "728213389121c01e8cf3e3998252de9dff3fd8c7eccfbcd56f95e616a58a4a97";

const IMMUTABLE_ICON_ASSETS = [
  ["../../assets/images/icon.png", REPOSITORY_ICON_SHA256],
  ["../../assets/images/splash-icon.png", REPOSITORY_ICON_SHA256],
  ["../../assets/images/android-icon-foreground.png", REPOSITORY_ICON_SHA256],
  [
    "../../assets/images/favicon.png",
    "6eb07919bb2661ea4865140e3ce00142786efe62e6071e11805f70712f4b7f4a",
  ],
  ["../../public/favicon.svg", "4d743caa8174555b7615d9c535c54e7f83080fc0563b69d37352499c7189298d"],
  [
    "../../public/favicon-light.svg",
    "4d743caa8174555b7615d9c535c54e7f83080fc0563b69d37352499c7189298d",
  ],
  [
    "../../public/favicon-dark.svg",
    "22b1676c47997553d33dd2a50114d6a466772132b9b4886b589a480e7c7734a2",
  ],
  [
    "../../../desktop/assets/icon.png",
    "df7ba555e73966c725a996701fb6e0b852728d4533c2a7cc5306ed11993515e9",
  ],
  [
    "../../../desktop/assets/icon.icns",
    "410d3eead22ac058c086bcf8724a6943cfde57cab8d35ebbaed82f8d88680e6b",
  ],
  [
    "../../../desktop/assets/icon.ico",
    "3da8a24c5442478020e4aeec8a7d76a776ff84181287d62de4bb6ae4726a3b66",
  ],
] as const;

describe("Factory identity assets", () => {
  it("keeps every configured repository icon byte-for-byte unchanged", () => {
    for (const [relativePath, expectedSha256] of IMMUTABLE_ICON_ASSETS) {
      const icon = readFileSync(new URL(relativePath, import.meta.url));
      expect(createHash("sha256").update(icon).digest("hex"), relativePath).toBe(expectedSha256);
    }
  });

  it("keeps both distributions on the invariant repository icon paths", () => {
    const appConfig = readFileSync(new URL("../../app.config.js", import.meta.url), "utf8");
    expect(appConfig).toContain('icon: "./assets/images/icon.png"');
    expect(appConfig).toContain('foregroundImage: "./assets/images/android-icon-foreground.png"');
    expect(appConfig).toContain('favicon: "./assets/images/favicon.png"');
    expect(appConfig).toContain('image: "./assets/images/splash-icon.png"');

    const desktopConfig = readFileSync(
      new URL("../../../desktop/electron-builder.yml", import.meta.url),
      "utf8",
    );
    expect(desktopConfig).toContain("icon: assets/icon.icns");
    expect(desktopConfig).toContain("icon: assets/icon.ico");
    expect(desktopConfig).toContain("from: assets/icon.png");
  });
});
