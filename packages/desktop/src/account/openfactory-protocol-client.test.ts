import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  OPENFACTORY_PROTOCOL_SCHEME,
  packagedDarwinAppBundlePath,
  registerOpenFactoryProtocolClient,
} from "./openfactory-protocol-client.js";

describe("openfactory protocol client", () => {
  it("resolves the hyphenated Software Factory.app bundle from the packaged executable", () => {
    expect(
      packagedDarwinAppBundlePath(
        "/tmp/release/mac-arm64/Software Factory.app/Contents/MacOS/open-Factory",
        "darwin",
        true,
      ),
    ).toBe("/tmp/release/mac-arm64/Software Factory.app");
  });

  it("does not treat the 0.6 openFactory preview path as the handler unless that binary is running", () => {
    expect(
      packagedDarwinAppBundlePath(
        "/tmp/release/mac-arm64/Software Factory.app/Contents/MacOS/open-Factory",
        "darwin",
        true,
      ),
    ).not.toContain("openFactory.app");
  });

  it("claims openfactory:// for the running packaged Software Factory.app", () => {
    const setAsDefaultProtocolClient = vi.fn(() => true);
    const refreshLaunchServices = vi.fn();
    registerOpenFactoryProtocolClient({
      defaultApp: false,
      argv: ["/tmp/release/mac-arm64/Software Factory.app/Contents/MacOS/open-Factory"],
      execPath: "/tmp/release/mac-arm64/Software Factory.app/Contents/MacOS/open-Factory",
      platform: "darwin",
      packaged: true,
      setAsDefaultProtocolClient,
      refreshLaunchServices,
    });
    expect(setAsDefaultProtocolClient).toHaveBeenCalledWith(OPENFACTORY_PROTOCOL_SCHEME);
    expect(refreshLaunchServices).toHaveBeenCalledWith(
      "/tmp/release/mac-arm64/Software Factory.app",
    );
    expect(refreshLaunchServices).not.toHaveBeenCalledWith(
      expect.stringContaining("openFactory.app"),
    );
  });

  it.each([
    { OPENKALS_DESKTOP_SMOKE: "1" },
    { OPENKALS_SMOKE_SKIP_OS_PROTOCOL: "1" },
    { OPENKALS_DESKTOP_SMOKE: "1", OPENKALS_SMOKE_SKIP_OS_PROTOCOL: "0" },
  ])("keeps ordinary protocol claiming unless both smoke flags are set: %o", (env) => {
    const setAsDefaultProtocolClient = vi.fn(() => true);
    const refreshLaunchServices = vi.fn();
    registerOpenFactoryProtocolClient({
      defaultApp: false,
      env,
      argv: [],
      execPath: "/tmp/Software Factory.app/Contents/MacOS/open-Factory",
      platform: "darwin",
      packaged: true,
      setAsDefaultProtocolClient,
      refreshLaunchServices,
    });
    expect(setAsDefaultProtocolClient).toHaveBeenCalledWith(OPENFACTORY_PROTOCOL_SCHEME);
    expect(refreshLaunchServices).toHaveBeenCalledWith("/tmp/Software Factory.app");
  });

  it("leaves the current OS protocol handler alone for the isolated packaged smoke", () => {
    const setAsDefaultProtocolClient = vi.fn(() => true);
    const refreshLaunchServices = vi.fn();
    registerOpenFactoryProtocolClient({
      defaultApp: false,
      env: { OPENKALS_DESKTOP_SMOKE: "1", OPENKALS_SMOKE_SKIP_OS_PROTOCOL: "1" },
      argv: [],
      execPath: "/tmp/Software Factory.app/Contents/MacOS/open-Factory",
      platform: "darwin",
      packaged: true,
      setAsDefaultProtocolClient,
      refreshLaunchServices,
    });
    expect(setAsDefaultProtocolClient).not.toHaveBeenCalled();
    expect(refreshLaunchServices).not.toHaveBeenCalled();
  });

  it("continues registering development Electron even if smoke flags are inherited", () => {
    const setAsDefaultProtocolClient = vi.fn(() => true);
    registerOpenFactoryProtocolClient({
      defaultApp: true,
      env: { OPENKALS_DESKTOP_SMOKE: "1", OPENKALS_SMOKE_SKIP_OS_PROTOCOL: "1" },
      argv: ["/usr/bin/electron", "/tmp/main.js"],
      execPath: "/usr/bin/electron",
      platform: "darwin",
      packaged: false,
      setAsDefaultProtocolClient,
    });
    expect(setAsDefaultProtocolClient).toHaveBeenCalledWith(
      OPENFACTORY_PROTOCOL_SCHEME,
      "/usr/bin/electron",
      ["/tmp/main.js"],
    );
  });

  it("registers unpackaged Electron with the script path", () => {
    const setAsDefaultProtocolClient = vi.fn(() => true);
    const script = path.join("/tmp", "packages", "desktop", "dist", "main.js");
    registerOpenFactoryProtocolClient({
      defaultApp: true,
      argv: ["/usr/bin/electron", script],
      execPath: "/usr/bin/electron",
      platform: "darwin",
      packaged: false,
      setAsDefaultProtocolClient,
      refreshLaunchServices: vi.fn(),
    });
    expect(setAsDefaultProtocolClient).toHaveBeenCalledWith(
      OPENFACTORY_PROTOCOL_SCHEME,
      "/usr/bin/electron",
      [script],
    );
  });
});
