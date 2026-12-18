import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { spawnProcess } from "@openkals/server";
import { buildAgentDeepLink, type AgentDeepLinkTarget } from "@openkals/protocol/agent-deep-link";

function findDesktopApp(): string | null {
  if (process.platform === "darwin") {
    const candidates = [
      "/Applications/KalFactory R Edition.app",
      path.join(homedir(), "Applications", "KalFactory R Edition.app"),
      "/Applications/KalFactory.app",
      path.join(homedir(), "Applications", "KalFactory.app"),
      "/Applications/open-Factory.app",
      path.join(homedir(), "Applications", "open-Factory.app"),
      "/Applications/openKals.app",
      path.join(homedir(), "Applications", "openKals.app"),
    ];

    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }

    return null;
  }

  if (process.platform === "linux") {
    const candidates = [
      "/usr/bin/KalFactory R Edition",
      "/opt/KalFactory R Edition/KalFactory R Edition",
      path.join(homedir(), "Applications", "KalFactory-R-Edition.AppImage"),
      "/usr/bin/KalFactory",
      "/opt/KalFactory/KalFactory",
      path.join(homedir(), "Applications", "KalFactory.AppImage"),
      "/usr/bin/open-Factory",
      "/opt/open-Factory/open-Factory",
      path.join(homedir(), "Applications", "open-Factory.AppImage"),
      "/usr/bin/openKals",
      "/opt/KalFactory-core/openKals",
      // COMPAT(repositoryRename): added in v2.8.5, remove after 2027-06-07 once old Linux installs have moved.
      "/opt/Software-Factory-Core/openKals",
      path.join(homedir(), "Applications", "openKals.AppImage"),
    ];

    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }

    return null;
  }

  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) {
      return null;
    }

    const kalFactory = path.join(localAppData, "Programs", "KalFactory", "KalFactory.exe");
    if (existsSync(kalFactory)) return kalFactory;
    const candidate = path.join(localAppData, "Programs", "open-Factory", "open-Factory.exe");
    if (existsSync(candidate)) {
      return candidate;
    }
    const legacy = path.join(localAppData, "Programs", "openKals", "openKals.exe");
    return existsSync(legacy) ? legacy : null;
  }

  return null;
}

function cleanEnvForDesktopLaunch(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // The CLI runs via ELECTRON_RUN_AS_NODE=1. On Linux/Windows the spawned
  // desktop process inherits the env directly, so we must strip it or the
  // desktop app would start as a bare Node process instead of Electron.
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  delete env.OPENKALS_NODE_ENV;
  return env;
}

function spawnDetached(command: string, args: string[]): void {
  spawnProcess(command, args, {
    detached: true,
    stdio: "ignore",
    env: cleanEnvForDesktopLaunch(),
  }).unref();
}

function launchDesktop(args: string[]): void {
  if (process.env.OPENKALS_DESKTOP_CLI === "1") {
    throw new Error("Cannot open KalFactory while running in desktop CLI passthrough mode.");
  }

  const desktopApp = findDesktopApp();
  if (!desktopApp) {
    throw new Error(
      "KalFactory desktop app not found. Install it from https://github.com/Kalmantic/KalFactory-core/releases",
    );
  }

  if (process.platform === "darwin") {
    // -n forces a new instance even if the app is already running. The new
    // instance relays its argv to the existing one through Electron's
    // single-instance lock. -g keeps the terminal in the foreground.
    spawnDetached("open", ["-n", "-g", "-a", desktopApp, "--args", ...args]);
    return;
  }

  spawnDetached(desktopApp, args);
}

export async function openDesktopWithProject(projectPath: string): Promise<void> {
  try {
    launchDesktop([projectPath]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

export async function openDesktopWithAgent(target: AgentDeepLinkTarget): Promise<void> {
  launchDesktop([buildAgentDeepLink(target)]);
}
