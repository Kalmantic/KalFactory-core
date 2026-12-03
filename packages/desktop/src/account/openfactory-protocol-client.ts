import path from "node:path";

export const OPENFACTORY_PROTOCOL_SCHEME = "openfactory";

export interface OpenFactoryProtocolClientHost {
  defaultApp: boolean;
  env?: NodeJS.ProcessEnv;
  argv: string[];
  execPath: string;
  platform: NodeJS.Platform;
  packaged: boolean;
  setAsDefaultProtocolClient: (scheme: string, execPath?: string, args?: string[]) => boolean;
  refreshLaunchServices?: (bundlePath: string) => void;
  onLaunchServicesError?: (error: unknown) => void;
}

export function packagedDarwinAppBundlePath(
  execPath: string,
  platform: NodeJS.Platform,
  packaged: boolean,
): string | null {
  if (platform !== "darwin" || !packaged) return null;
  const marker = ".app/Contents/MacOS/";
  const index = execPath.lastIndexOf(marker);
  if (index === -1) return null;
  return execPath.slice(0, index + ".app".length);
}

export function registerOpenFactoryProtocolClient(host: OpenFactoryProtocolClientHost): void {
  // A signed packaged smoke runs beside the user's own installation. Both flags
  // must be explicit so that ordinary launches keep their usual URL handler.
  if (
    host.packaged &&
    !host.defaultApp &&
    host.env?.OPENKALS_DESKTOP_SMOKE === "1" &&
    host.env.OPENKALS_SMOKE_SKIP_OS_PROTOCOL === "1"
  ) {
    return;
  }
  if (host.defaultApp) {
    const appPath = host.argv[1];
    if (!appPath) return;
    host.setAsDefaultProtocolClient(OPENFACTORY_PROTOCOL_SCHEME, host.execPath, [
      path.resolve(appPath),
    ]);
    return;
  }
  host.setAsDefaultProtocolClient(OPENFACTORY_PROTOCOL_SCHEME);
  const bundlePath = packagedDarwinAppBundlePath(host.execPath, host.platform, host.packaged);
  if (!bundlePath) return;
  try {
    host.refreshLaunchServices?.(bundlePath);
  } catch (error) {
    host.onLaunchServicesError?.(error);
  }
}
