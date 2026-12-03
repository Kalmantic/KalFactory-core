// Test-only. Install before loading the private daemon or a trusted plugin controller.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

if (process.env.OPENFACTORY_RUNTIME_SIGNAL_ACTIVE !== "1") {
  if (process.platform !== "darwin") throw new Error("Runtime signal isolation requires macOS");
  const configuration = JSON.parse(process.env.OPENFACTORY_RUNTIME_SIGNAL_BOUNDARY);
  const { profile, trustedNodeEntries } = configuration;
  if (typeof profile !== "string" || !Array.isArray(trustedNodeEntries)) {
    throw new Error("Missing private runtime-signal configuration");
  }
  const prefix = ["-f", profile];
  const sandbox = "/usr/bin/sandbox-exec";

  function runtimeEnvironment(environment = process.env) {
    return { ...environment, OPENFACTORY_RUNTIME_SIGNAL_ACTIVE: "1" };
  }

  // Intercept normalized asynchronous launches so exec/fork, shell:true and imported
  // aliases cannot skip the boundary. The shell itself must start inside it.
  const originalSpawn = childProcess.ChildProcess.prototype.spawn;
  childProcess.ChildProcess.prototype.spawn = function (options) {
    const trusted =
      options.file === process.execPath &&
      options.stdio?.includes("ipc") &&
      trustedNodeEntries.includes(options.args.at(-1));
    const envPairs = (options.envPairs ?? []).filter(
      (pair) => !pair.startsWith("OPENFACTORY_RUNTIME_SIGNAL_ACTIVE="),
    );
    const launch = trusted
      ? {
          ...options,
          // fork can replace execArgv and strip the parent's preload.
          args: [options.args[0], "--import", import.meta.url, ...options.args.slice(1)],
          envPairs: [
            ...envPairs.filter((pair) => !pair.startsWith("OPENFACTORY_RUNTIME_SIGNAL_BOUNDARY=")),
            `OPENFACTORY_RUNTIME_SIGNAL_BOUNDARY=${process.env.OPENFACTORY_RUNTIME_SIGNAL_BOUNDARY}`,
          ],
        }
      : {
          ...options,
          file: sandbox,
          args: [sandbox, ...prefix, options.file, ...options.args.slice(1)],
          envPairs: [...envPairs, "OPENFACTORY_RUNTIME_SIGNAL_ACTIVE=1"],
        };
    return originalSpawn.call(this, launch);
  };

  // Synchronous launches bypass ChildProcess.prototype.spawn. Keep them boxed too.
  const originalSpawnSync = childProcess.spawnSync;
  const originalExecFileSync = childProcess.execFileSync;
  function synchronousLaunch(file, args, options) {
    if (!Array.isArray(args)) {
      options = args;
      args = [];
    }
    options ??= {};
    const command = options.shell
      ? [
          typeof options.shell === "string" ? options.shell : "/bin/sh",
          "-c",
          [file, ...args].join(" "),
        ]
      : [file, ...args];
    return {
      args: [...prefix, ...command],
      options: { ...options, shell: false, env: runtimeEnvironment(options.env) },
    };
  }
  childProcess.spawnSync = function (file, args, options) {
    const launch = synchronousLaunch(file, args, options);
    return originalSpawnSync(sandbox, launch.args, launch.options);
  };
  childProcess.execFileSync = function (file, args, options) {
    const launch = synchronousLaunch(file, args, options);
    return originalExecFileSync(sandbox, launch.args, launch.options);
  };
  childProcess.execSync = function (command, options) {
    const launch = synchronousLaunch(command, [], { ...options, shell: options?.shell || true });
    return originalExecFileSync(sandbox, launch.args, launch.options);
  };
  syncBuiltinESMExports();
}
