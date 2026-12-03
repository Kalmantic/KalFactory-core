import path from "node:path";
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** macOS's setuid ps cannot execute in this sandbox. Keep an unprivileged test copy. */
export async function preparePrivateProcessInspection(root: string): Promise<string> {
  if (process.platform !== "darwin")
    throw new Error(
      "Private process-signal isolation requires macOS; choose an isolated host or VM",
    );
  const directory = await mkdtemp(path.join(root, "process-inspection-"));
  const target = path.join(directory, "ps");
  try {
    await copyFile("/bin/ps", target);
    await chmod(target, 0o755);
    // The disposable copy has ordinary user privileges; signing its changed
    // execution attributes uses no Apple credentials and adds no entitlements.
    await promisify(execFile)("/usr/bin/codesign", ["--force", "--sign", "-", target]);
    await promisify(execFile)("/usr/bin/codesign", ["--verify", "--strict", target]);
    return directory;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

/** Test-only: descendants can signal their sandbox peers, never other host processes. */
export function withPrivateProcessSignalBoundary(
  launch: { command: string; args: string[] },
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  if (platform !== "darwin") {
    throw new Error(
      "Private process-signal isolation requires macOS; choose an isolated host or VM",
    );
  }
  return {
    command: "/usr/bin/sandbox-exec",
    args: [
      "-f",
      path.join(__dirname, "private-process-signals.sb"),
      launch.command,
      ...launch.args,
    ],
  };
}
