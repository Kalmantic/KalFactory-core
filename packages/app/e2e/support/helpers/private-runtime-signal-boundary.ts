import path from "node:path";
import { pathToFileURL } from "node:url";

/** Test controllers stay outside; every native/runtime child gets its own signal sandbox. */
export function privateRuntimeSignalEnvironment(
  environment: NodeJS.ProcessEnv,
  trustedNodeEntries: string[],
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (platform !== "darwin") {
    throw new Error(
      "Private runtime-signal isolation requires macOS; choose an isolated host or VM",
    );
  }
  if (trustedNodeEntries.some((entry) => !path.isAbsolute(entry))) {
    throw new Error("Trusted test controllers must have absolute entrypoints");
  }
  const preload = pathToFileURL(path.join(__dirname, "private-runtime-signal-preload.mjs")).href;
  return {
    ...environment,
    NODE_OPTIONS: `${environment.NODE_OPTIONS ?? ""} --import ${preload}`.trim(),
    OPENFACTORY_RUNTIME_SIGNAL_BOUNDARY: JSON.stringify({
      profile: path.join(__dirname, "private-process-signals.sb"),
      trustedNodeEntries,
    }),
    OPENFACTORY_RUNTIME_SIGNAL_ACTIVE: undefined,
  };
}
