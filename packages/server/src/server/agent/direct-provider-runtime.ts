import pino from "pino";
import type { ProviderAuthStatus } from "@openkals/protocol/agent-types";
import { loadConfig } from "../config.js";
import type {
  AgentClient,
  AgentProvider,
  AgentSession,
  AgentStreamEvent,
} from "./agent-sdk-types.js";
import {
  buildProviderRegistry,
  shutdownAgentClients,
  type ProviderDefinition,
} from "./provider-registry.js";

// Providers without the daemon. Factory Medic diagnoses a run while the daemon is down or hung,
// so it reaches a provider here, in its own process: the providers and their order come from the
// host config the daemon reads, and each provider's own client runs its CLI with that CLI's own
// sign-in. Nothing is hardcoded and no key is copied.

const SURVEY_TIMEOUT_MS = 20_000;
const OPEN_TIMEOUT_MS = 60_000;
const ASK_TIMEOUT_MS = 5 * 60_000;
/** Ending a session or a client never holds Medic up longer than this. */
const RELEASE_TIMEOUT_MS = 10_000;
const READ_ONLY_REFUSAL =
  "This session only reads. Do not run commands; answer from what you have.";

export interface DirectProviderStatus {
  provider: string;
  label: string;
  enabled: boolean;
  /** The provider's CLI answered. */
  installed: boolean;
  /** What the CLI says about its own sign-in; null when it does not say. */
  auth: ProviderAuthStatus | null;
  models: { id: string; isDefault: boolean }[];
  modes: { id: string; label: string }[];
  error: string | null;
}

export interface DirectAnswer {
  text: string | null;
  problem: string | null;
}

export interface DirectSession {
  ask(
    prompt: string,
    options?: { outputSchema?: unknown; timeoutMs?: number },
  ): Promise<DirectAnswer>;
  close(): Promise<void>;
}

export interface DirectProviderRuntime {
  /** Every provider in the host's order, checked through its own CLI. */
  survey(): Promise<DirectProviderStatus[]>;
  /** Opens a session with one provider; every tool it asks for is refused. */
  open(input: {
    provider: string;
    cwd: string;
    model: string;
    modeId: string;
    title: string;
  }): Promise<DirectSession>;
}

function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${String(ms)} ms`)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** Best effort: a release that hangs or fails is abandoned after its deadline. */
async function release(work: () => Promise<unknown>, label: string): Promise<void> {
  await withDeadline(Promise.resolve().then(work), RELEASE_TIMEOUT_MS, label).catch(
    () => undefined,
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createDirectProviderRuntime(options: {
  openkalsHome: string;
  logger?: pino.Logger;
  /** Tests replace the registry; the runtime builds it from the host config otherwise. */
  registry?: () => Record<string, ProviderDefinition>;
}): DirectProviderRuntime {
  const logger = options.logger ?? pino({ level: "silent" });
  const registry =
    options.registry ??
    (() => {
      const config = loadConfig(options.openkalsHome);
      return buildProviderRegistry(logger, {
        runtimeSettings: config.agentProviderSettings,
        providerOverrides: config.providerOverrides,
        isDev: config.isDev === true,
      });
    });

  async function check(
    provider: string,
    definition: ProviderDefinition,
  ): Promise<{ status: DirectProviderStatus; client: AgentClient | null }> {
    const base: DirectProviderStatus = {
      provider,
      label: definition.label,
      enabled: definition.enabled,
      installed: false,
      auth: null,
      models: [],
      modes: [],
      error: null,
    };
    if (!definition.enabled) return { status: base, client: null };
    let client: AgentClient | null = null;
    const controller = new AbortController();
    let installed = false;
    try {
      client = definition.createClient(logger);
      installed = await withDeadline(
        client.isAvailable(controller.signal),
        SURVEY_TIMEOUT_MS,
        `${provider} availability`,
      );
      if (!installed) return { status: base, client };
      const catalog = await withDeadline(
        definition.fetchCatalog({ scope: "global", force: false }, client ?? undefined, {
          signal: controller.signal,
          runActivity: (_name, operation) => operation(),
        }),
        SURVEY_TIMEOUT_MS,
        `${provider} catalog`,
      );
      return {
        status: {
          ...base,
          installed: true,
          auth: catalog.authStatus ?? null,
          models: catalog.models.map((model) => ({
            id: model.id,
            isDefault: model.isDefault === true,
          })),
          modes: catalog.modes.map((mode) => ({ id: mode.id, label: mode.label ?? mode.id })),
        },
        client,
      };
    } catch (error) {
      controller.abort();
      return { status: { ...base, installed, error: message(error) }, client };
    }
  }

  return {
    async survey() {
      const entries = Object.entries(registry());
      const checked = await Promise.all(
        entries.map(([provider, definition]) => check(provider, definition)),
      );
      await release(
        () =>
          shutdownAgentClients(
            checked.flatMap((entry) => (entry.client ? [entry.client] : [])),
            logger,
          ),
        "survey shutdown",
      );
      return checked.map((entry) => entry.status);
    },

    async open(input) {
      const definition = registry()[input.provider];
      if (!definition?.enabled) throw new Error(`Provider ${input.provider} is not configured`);
      const client = definition.createClient(logger);
      let session: AgentSession;
      try {
        session = await withDeadline(
          client.createSession(
            {
              provider: input.provider as AgentProvider,
              cwd: input.cwd,
              model: input.model,
              modeId: input.modeId,
              title: input.title,
              internal: true,
            },
            undefined,
            { persistSession: false },
          ),
          OPEN_TIMEOUT_MS,
          `${input.provider} session`,
        );
      } catch (error) {
        await release(() => shutdownAgentClients([client], logger), "client shutdown");
        throw error;
      }
      const unsubscribe = session.subscribe((event: AgentStreamEvent) => {
        if (event.type !== "permission_requested") return;
        void session
          .respondToPermission(event.request.id, { behavior: "deny", message: READ_ONLY_REFUSAL })
          .catch(() => undefined);
      });
      return {
        async ask(prompt, askOptions) {
          try {
            const result = await withDeadline(
              session.run(prompt, { outputSchema: askOptions?.outputSchema }),
              askOptions?.timeoutMs ?? ASK_TIMEOUT_MS,
              `${input.provider} answer`,
            );
            if (result.canceled) return { text: null, problem: "canceled" };
            const text =
              result.finalText ||
              result.timeline.findLast((item) => item.type === "assistant_message")?.text ||
              null;
            return { text, problem: text ? null : "empty" };
          } catch (error) {
            await release(() => session.interrupt(), "interrupt");
            return { text: null, problem: message(error) };
          }
        },
        async close() {
          unsubscribe();
          await release(() => session.close(), "session close");
          await release(() => shutdownAgentClients([client], logger), "client shutdown");
        },
      };
    },
  };
}
