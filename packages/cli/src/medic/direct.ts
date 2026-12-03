import type { DirectAnswer, DirectProviderRuntime, DirectSession } from "@openkals/server";
import { DIRECT_HEALER_PREFIX, type DirectPorts } from "./healer.js";

export type { DirectPorts };

// Medic's way to a provider without the daemon (design/factory-medic.md R37). The runtime reads
// the host's providers from its config and runs each through the provider's own CLI and sign-in;
// this file gives Medic the healer ports on top of it.

export function createDirectPorts(runtime: DirectProviderRuntime): DirectPorts {
  const sessions = new Map<
    string,
    { session: DirectSession; outputSchema: unknown; first: Promise<DirectAnswer> }
  >();
  let next = 0;
  return {
    survey: () => runtime.survey(),
    async startHealer(run, input) {
      const session = await runtime.open({
        provider: input.provider,
        cwd: run.cwd,
        model: input.model,
        modeId: input.modeId,
        title: `Healer · ${run.name}`,
      });
      next += 1;
      const id = `${DIRECT_HEALER_PREFIX}${String(next)}`;
      sessions.set(id, {
        session,
        outputSchema: input.outputSchema,
        first: session.ask(input.prompt, { outputSchema: input.outputSchema }),
      });
      return id;
    },
    async healerAnswer(agentId, followUp) {
      const entry = sessions.get(agentId);
      if (!entry) return { text: null, problem: "gone" };
      const first = await entry.first;
      if (!followUp) return first;
      return entry.session.ask(followUp, { outputSchema: entry.outputSchema });
    },
    async releaseHealer(agentId) {
      const entry = sessions.get(agentId);
      sessions.delete(agentId);
      await entry?.session.close();
    },
    async close() {
      const open = [...sessions.values()];
      sessions.clear();
      await Promise.all(open.map((entry) => entry.session.close()));
    },
  };
}
