import { execFileSync } from "node:child_process";
import { app } from "electron";
import log from "electron-log/main";
import { registerOpenFactoryProtocolClient } from "./openfactory-protocol-client.js";

export function claimOpenFactoryOsProtocol(): void {
  registerOpenFactoryProtocolClient({
    defaultApp: Boolean(process.defaultApp),
    env: process.env,
    argv: process.argv,
    execPath: process.execPath,
    platform: process.platform,
    packaged: app.isPackaged,
    setAsDefaultProtocolClient: (scheme, execPath, args) => {
      if (execPath) return app.setAsDefaultProtocolClient(scheme, execPath, args);
      return app.setAsDefaultProtocolClient(scheme);
    },
    refreshLaunchServices: (bundlePath) => {
      execFileSync(
        "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
        ["-f", bundlePath],
        { stdio: "ignore" },
      );
    },
    onLaunchServicesError: (error) => {
      log.warn("[account] failed to claim openfactory:// for open-Factory", error);
    },
  });
}
