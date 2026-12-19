import type { Logger } from "pino";

import type {
  AgentClient,
  AgentLaunchContext,
  AgentModelDefinition,
  AgentPersistenceHandle,
  AgentSession,
  AgentSessionConfig,
  FetchCatalogOptions,
  ProviderCatalog,
  ProviderRefreshContext,
} from "../../agent-sdk-types.js";
import type { ProviderRuntimeSettings } from "../../provider-launch-config.js";
import { modelsFromOpenAiList, resolveOpenModelsConfig, type OpenModelsConfig } from "./config.js";
import {
  OPEN_MODELS_MODES,
  OPEN_MODELS_PROVIDER,
  OpenModelsSession,
  type OpenModelsFetch,
} from "./session.js";
import type { ShellRunInput } from "./shell.js";

export interface OpenModelsAgentClientOptions {
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  fetch?: OpenModelsFetch;
  runCommand?: (input: ShellRunInput) => Promise<number>;
}

function modelDefinitions(
  config: OpenModelsConfig,
  models: { id: string; label: string }[],
): AgentModelDefinition[] {
  return models.map((model, index) => ({
    provider: OPEN_MODELS_PROVIDER,
    id: model.id,
    label: model.label,
    isDefault:
      model.id === config.model ||
      (index === 0 && models.every((entry) => entry.id !== config.model)),
  }));
}

export class OpenModelsAgentClient implements AgentClient {
  readonly provider = OPEN_MODELS_PROVIDER;
  readonly capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsSessionListing: false,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: false,
    supportsToolInvocations: true,
    supportsRewindConversation: false,
    supportsRewindFiles: false,
    supportsRewindBoth: false,
  };
  private readonly runtimeSettings?: ProviderRuntimeSettings;
  private readonly fetchImpl?: OpenModelsFetch;
  private readonly runCommand?: (input: ShellRunInput) => Promise<number>;

  constructor(options: OpenModelsAgentClientOptions) {
    this.runtimeSettings = options.runtimeSettings;
    this.fetchImpl = options.fetch;
    this.runCommand = options.runCommand;
    options.logger.debug({ provider: OPEN_MODELS_PROVIDER }, "open models client ready");
  }

  async createSession(
    config: AgentSessionConfig,
    _launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    return this.openSession(config, config.cwd);
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
  ): Promise<AgentSession> {
    const cwd =
      typeof handle.metadata?.cwd === "string" ? handle.metadata.cwd : (overrides?.cwd ?? "");
    return this.openSession(
      { provider: OPEN_MODELS_PROVIDER, cwd, ...overrides },
      cwd,
      handle.sessionId,
    );
  }

  async fetchCatalog(
    _options: FetchCatalogOptions,
    context?: ProviderRefreshContext,
  ): Promise<ProviderCatalog> {
    const config = this.requireConfig();
    const models = await this.discoverModels(config, context?.signal);
    return {
      models: modelDefinitions(config, models),
      modes: OPEN_MODELS_MODES,
      defaultModeId: "ask",
    };
  }

  async isAvailable(): Promise<boolean> {
    return resolveOpenModelsConfig(this.runtimeSettings?.env, process.env) !== null;
  }

  async getDiagnostic(): Promise<{ diagnostic: string }> {
    const config = resolveOpenModelsConfig(this.runtimeSettings?.env, process.env);
    if (!config) {
      return {
        diagnostic:
          "Open models are off. Set OPENAI_BASE_URL to an OpenAI-compatible endpoint such as Ollama, OpenRouter, vLLM, Together, or Groq.",
      };
    }
    return { diagnostic: `Open models: ${config.baseUrl} model ${config.model}` };
  }

  private requireConfig(): OpenModelsConfig {
    const config = resolveOpenModelsConfig(this.runtimeSettings?.env, process.env);
    if (!config) {
      throw new Error("Open models need OPENAI_BASE_URL. Claude is not required.");
    }
    return config;
  }

  private openSession(
    config: AgentSessionConfig,
    cwd: string,
    sessionId?: string,
  ): OpenModelsSession {
    return new OpenModelsSession({
      config: this.requireConfig(),
      cwd,
      modeId: config.modeId,
      sessionId,
      fetch: this.fetchImpl,
      runCommand: this.runCommand,
    });
  }

  private async discoverModels(config: OpenModelsConfig, signal?: AbortSignal) {
    const fetchImpl = this.fetchImpl ?? ((url, init) => fetch(url, init));
    try {
      const response = await fetchImpl(`${config.baseUrl}/models`, {
        method: "GET",
        headers: { authorization: `Bearer ${config.apiKey}` },
        signal,
      });
      if (!response.ok) return [{ id: config.model, label: config.model }];
      return modelsFromOpenAiList(await response.text(), config.model);
    } catch {
      return [{ id: config.model, label: config.model }];
    }
  }
}
