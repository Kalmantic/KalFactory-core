import { describe, expect, it } from "vitest";
import {
  derivePackagedRuntime,
  snapshotPackagedRuntime,
  createPluginTrustedHostContext,
  PACKAGED_REA_POLICY,
} from "./packaged-runtime.js";
const helper =
  "/Applications/KalFactory R Edition.app/Contents/Frameworks/KalFactory R Edition Helper.app/Contents/MacOS/KalFactory R Edition Helper";
describe("packaged plugin location and connected host", () => {
  it("derives only the exact packaged Helper, with fixed product identity policy", () => {
    expect(derivePackagedRuntime(helper, "darwin")).toEqual({
      resourcesPath: "/Applications/KalFactory R Edition.app/Contents/Resources",
      nodeExecPath: helper,
    });
    expect(PACKAGED_REA_POLICY.teamId).toBe("W9YFTLP24W");
    expect(PACKAGED_REA_POLICY.bundleIdentifier).toBe("app.openfactory.desktop");
    for (const value of [
      "/usr/local/bin/node",
      helper.replace("KalFactory R Edition Helper.app", "other Helper.app"),
      helper.replace("/Applications/", "/Applications/../Applications/"),
      helper + "/extra",
      "relative" + helper,
      helper + "\0",
    ]) {
      expect(derivePackagedRuntime(value, "darwin")).toBeNull();
    }
    expect(derivePackagedRuntime(helper, "linux")).toBeNull();
  });
  it("snapshots location data and refuses malformed metadata without getters", () => {
    const source = {
      resourcesPath: "/Applications/KalFactory R Edition.app/Contents/Resources",
      nodeExecPath: helper,
    };
    const snapshot = snapshotPackagedRuntime(source);
    source.resourcesPath = "/changed";
    expect(snapshot?.resourcesPath).toBe(
      "/Applications/KalFactory R Edition.app/Contents/Resources",
    );
    expect(Object.isFrozen(snapshot)).toBe(true);
    let reads = 0;
    expect(
      snapshotPackagedRuntime({
        get nodeExecPath() {
          reads++;
          return helper;
        },
        resourcesPath: "/Applications/KalFactory R Edition.app/Contents/Resources",
      }),
    ).toBeNull();
    expect(reads).toBe(0);
    expect(snapshotPackagedRuntime({ ...source, extra: true })).toBeNull();
  });
  it("binds immutable host to connected daemon state home and configured plugin", () => {
    const info = { serverId: "owned-daemon", home: "/private/qa/daemon-home" };
    const host = createPluginTrustedHostContext(
      "factory",
      info,
      derivePackagedRuntime(helper, "darwin"),
    );
    info.home = "/changed";
    expect(host).toMatchObject({
      serverId: "owned-daemon",
      home: "/private/qa/daemon-home",
      pluginId: "factory",
      installationId: "factory",
    });
    expect(Object.isFrozen(host)).toBe(true);
    expect(Object.isFrozen(host?.packagedRuntime)).toBe(true);
  });
  it("legacy or malformed server metadata cannot grant REA context", () => {
    for (const info of [
      null,
      {},
      { serverId: "owned" },
      { serverId: "", home: "/private/qa" },
      { serverId: "owned", home: "relative" },
      { serverId: "owned", home: "/private/../qa" },
    ])
      expect(createPluginTrustedHostContext("factory", info, null)).toBeUndefined();
    expect(
      createPluginTrustedHostContext(
        "factory",
        { serverId: "owned", home: "/private/qa" },
        { resourcesPath: "/foreign", nodeExecPath: helper },
      )?.packagedRuntime,
    ).toBeNull();
  });
});
