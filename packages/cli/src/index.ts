import { runCheckoutBuildPreflight } from "./dev-build-preflight.js";
import { runCli } from "./run.js";

void runCheckoutBuildPreflight;

const exitCode = await runCli(process.argv.slice(2), {
  nodeArgv: [process.argv[0] ?? "node", process.argv[1] ?? "openkals"],
});
process.exitCode = exitCode;
