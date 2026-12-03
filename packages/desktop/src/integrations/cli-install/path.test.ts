import { describe, expect, it } from "vitest";
import { resolveCliInstallSourcePath } from "./path";

describe("cli-install-path", () => {
  it("uses the bundled shim for packaged macOS installs", () => {
    expect(
      resolveCliInstallSourcePath({
        platform: "darwin",
        isPackaged: true,
        executablePath: "/Applications/openKals.app/Contents/MacOS/openKals",
        shimPath: "/Applications/openKals.app/Contents/Resources/bin/openkals",
      }),
    ).toBe("/Applications/openKals.app/Contents/Resources/bin/openkals");
  });

  it("prefers the original AppImage path on linux", () => {
    expect(
      resolveCliInstallSourcePath({
        platform: "linux",
        isPackaged: true,
        executablePath: "/tmp/.mount_openkals123/openkals",
        shimPath: "/tmp/.mount_openkals123/resources/bin/openkals",
        appImagePath: "/home/user/Applications/openKals.AppImage",
      }),
    ).toBe("/home/user/Applications/openKals.AppImage");
  });

  it("falls back to the shim on windows and in development", () => {
    expect(
      resolveCliInstallSourcePath({
        platform: "win32",
        isPackaged: true,
        executablePath: "C:\\Users\\user\\AppData\\Local\\Programs\\openKals\\openKals.exe",
        shimPath:
          "C:\\Users\\user\\AppData\\Local\\Programs\\openKals\\resources\\bin\\openkals.cmd",
      }),
    ).toBe("C:\\Users\\user\\AppData\\Local\\Programs\\openKals\\resources\\bin\\openkals.cmd");

    expect(
      resolveCliInstallSourcePath({
        platform: "linux",
        isPackaged: false,
        executablePath: "/opt/Software-Factory-Core/openkals",
        shimPath: "/opt/Software-Factory-Core/resources/bin/openkals",
      }),
    ).toBe("/opt/Software-Factory-Core/resources/bin/openkals");
  });
});
