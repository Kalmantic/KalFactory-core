// Imported first by main.ts: nothing may read the openKals settings before this runs.
// See inherited-agent-env.ts for why a packaged app opened by an agent drops them.
import { app } from "electron";
import { parsePassthroughCliArgsFromArgv } from "./daemon/cli/passthrough.js";
import { dropInheritedAgentEnv } from "./inherited-agent-env.js";

/** The inherited settings this launch ignored, for main.ts to log once logging is up. */
export const droppedInheritedAgentEnv = dropInheritedAgentEnv({
  env: process.env,
  isPackaged: app.isPackaged,
  cliPassthrough: parsePassthroughCliArgsFromArgv(process.argv) !== null,
});
