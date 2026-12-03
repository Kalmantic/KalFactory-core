/**
 * An agent that runs `open -a open-Factory` passes its own environment to the app it opens. That
 * environment names the agent's daemon home and listen address (a repo dev home on 6768, say), so
 * a packaged app started from it ran against that home instead of the user's ~/.openkals: its
 * daemon, its Medic and its runs all pointed at another host's files. A packaged app opened from
 * inside an agent therefore starts from none of the openKals settings it inherited.
 *
 * A development build keeps them: `npm run dev:desktop` chooses its home through OPENKALS_HOME.
 */
const AGENT_MARKERS = ["OPENKALS_AGENT_ID", "OPENKALS_AGENT_CWD"] as const;

export function inheritedAgentEnvKeys(env: NodeJS.ProcessEnv): string[] {
  const fromAgent =
    AGENT_MARKERS.some((key) => Boolean(env[key])) || env.OPENKALS_DEV_MANAGED_HOME === "1";
  if (!fromAgent) return [];
  return Object.keys(env).filter((key) => key.startsWith("OPENKALS_"));
}

export function dropInheritedAgentEnv(input: {
  env: NodeJS.ProcessEnv;
  isPackaged: boolean;
  cliPassthrough: boolean;
}): string[] {
  // The bundled CLI runs on behalf of the agent that called it, so it keeps the agent's settings.
  if (!input.isPackaged || input.cliPassthrough) return [];
  const keys = inheritedAgentEnvKeys(input.env);
  for (const key of keys) delete input.env[key];
  return keys;
}
