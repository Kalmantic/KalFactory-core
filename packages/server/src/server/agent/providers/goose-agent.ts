import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { Logger } from "pino";
import type { RequestPermissionRequest, SessionConfigOption } from "@agentclientprotocol/sdk";
import { parse } from "yaml";

import { composeSystemPromptParts } from "../system-prompt.js";
import { resolveopenKalsHome } from "../../openkals-home.js";
import { ensurePrivateDirectory, writePrivateFileAtomicSync } from "../../private-files.js";
import { ACPAgentClient, type ACPSessionReadyHook } from "./acp-agent.js";
import type {
  AgentLaunchContext,
  AgentPersistenceHandle,
  AgentSessionConfig,
} from "../agent-sdk-types.js";

// The ACP transport is not itself a model vendor. Only explicitly qualified
// Goose providers may participate in Factory's model-family comparison.
const GOOSE_VENDOR_BY_PROVIDER: Readonly<Record<string, string>> = {
  zai_coding_plan: "zai",
  // The user's dedicated OpenFactory endpoint, registered as a Goose custom
  // provider whose model ids are OpenAI-style vendor/model pairs.
  openfactory: "openfactory",
};
// Goose includes the configured model even when it is not supported by the
// backend, so its ACP option list alone cannot establish model availability.
const VERIFIED_GOOSE_MODELS: Readonly<Record<string, ReadonlySet<string>>> = {
  zai_coding_plan: new Set(["glm-5.3", "glm-5.3-flash"]),
  openfactory: new Set(["dedicated/openfactory"]),
};

function validateGooseModel(
  backend: string,
  selected: unknown,
  session?: AgentSessionConfig,
): string {
  if (!selected || typeof selected !== "object" || Array.isArray(selected))
    throw new Error("Goose provider configuration is invalid.");
  const entry = selected as Record<string, unknown>;
  // Model ids may be OpenAI-style vendor/model pairs; the verified-set exact
  // match below remains the safety gate.
  const MODEL_ID = /^[A-Za-z0-9._/-]+$/;
  if (
    Object.keys(entry).some((key) => !["model", "enabled", "configured"].includes(key)) ||
    typeof entry.model !== "string" ||
    !MODEL_ID.test(entry.model) ||
    entry.enabled !== true ||
    entry.configured !== true
  ) {
    throw new Error("Goose provider configuration is not supported safely by Factory.");
  }
  let model = entry.model;
  if (session?.model) {
    const prefix = `${backend}/`;
    if (!session.model.startsWith(prefix))
      throw new Error("Goose provider changed since discovery; refresh and retry.");
    model = session.model.slice(prefix.length);
    if (!MODEL_ID.test(model)) throw new Error("Goose model is invalid.");
  }
  if (!VERIFIED_GOOSE_MODELS[backend]?.has(model)) {
    throw new Error("Goose model is not supported safely by Factory.");
  }
  return model;
}

function readGooseSelection(session?: AgentSessionConfig): { backend: string; model: string } {
  const sourceRoot = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const source = join(sourceRoot, "goose", "config.yaml");
  let data: unknown;
  try {
    if (statSync(source).size > 1024 * 1024) throw new Error("Config too large");
    data = parse(readFileSync(source, "utf8"), { maxAliasCount: 0 });
  } catch {
    throw new Error("Goose configuration could not be read safely. Configure Goose and retry.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Goose configuration is invalid.");
  const config = data as Record<string, unknown>;
  const backend = config.active_provider;
  const providers = config.providers;
  if (
    typeof backend !== "string" ||
    !Object.hasOwn(GOOSE_VENDOR_BY_PROVIDER, backend) ||
    !providers ||
    typeof providers !== "object" ||
    Array.isArray(providers)
  ) {
    throw new Error("Factory supports Goose configured with a qualified provider only.");
  }
  const selected = (providers as Record<string, unknown>)[backend];
  return { backend, model: validateGooseModel(backend, selected, session) };
}

/** Copy only the validated, non-secret built-in provider selection. Goose's
 * own keychain remains available, but its user profile extensions never run. */
export async function prepareGooseLaunchEnv(
  session?: AgentSessionConfig,
  launchEnv?: Record<string, string>,
): Promise<{
  env: Record<string, string | undefined>;
  cleanup: () => void;
}> {
  const { backend, model } = readGooseSelection(session);
  const root = join(resolveopenKalsHome(), "factory-goose");
  ensurePrivateDirectory(root);
  const configRoot = mkdtempSync(join(root, "profile-"));
  const partition = createHash("sha256").update(`${backend}\0${model}`).digest("hex").slice(0, 24);
  const dataRoot = join(root, "sessions", partition, "data");
  const stateRoot = join(root, "sessions", partition, "state");
  const cleanup = () => {
    try {
      rmSync(configRoot, { recursive: true, force: true });
    } catch {}
  };
  try {
    for (const dir of [configRoot, dataRoot, stateRoot]) ensurePrivateDirectory(dir);
    writePrivateFileAtomicSync(
      join(configRoot, "goose", "config.yaml"),
      JSON.stringify({
        active_provider: backend,
        providers: { [backend]: { model, enabled: true, configured: true } },
        extensions: {},
        GOOSE_TELEMETRY_ENABLED: false,
      }),
    );
    // A custom Goose backend needs its definition in the private profile, but
    // never its secret: goose reads the key from its own keyring exactly as
    // the user's interactive goose does. The api_key_env entry keeps only the
    // variable name; any other inline key shape fails closed.
    const userConfigRoot = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    const customProviderSource = join(
      userConfigRoot,
      "goose",
      "custom_providers",
      `${backend}.json`,
    );
    if (existsSync(customProviderSource)) {
      let definition: Record<string, unknown>;
      try {
        definition = JSON.parse(readFileSync(customProviderSource, "utf8")) as Record<
          string,
          unknown
        >;
      } catch {
        throw new Error("Goose custom provider settings are not supported safely by Factory.");
      }
      if (typeof definition.api_key === "string" && definition.api_key.length > 0) {
        throw new Error("Goose custom provider settings are not supported safely by Factory.");
      }
      if (typeof definition.api_key_env === "string") {
        definition.api_key_env = definition.api_key_env.split("=")[0]!;
      }
      const customProviderRoot = join(configRoot, "goose", "custom_providers");
      ensurePrivateDirectory(customProviderRoot);
      writePrivateFileAtomicSync(
        join(customProviderRoot, `${backend}.json`),
        JSON.stringify(definition),
      );
    }
    const env: Record<string, string | undefined> = {};
    for (const key of [...Object.keys(process.env), ...Object.keys(launchEnv ?? {})]) {
      if (key.startsWith("GOOSE_")) env[key] = undefined;
    }
    Object.assign(env, {
      XDG_CONFIG_HOME: configRoot,
      XDG_DATA_HOME: dataRoot,
      XDG_STATE_HOME: stateRoot,
      GOOSE_PROVIDER: backend,
      GOOSE_MODEL: model,
    });
    return { env, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function selectedValue(options: readonly SessionConfigOption[], id: string): string | null {
  const option = options.find((entry) => entry.id === id);
  return option?.type === "select" ? option.currentValue : null;
}

function vendorForOptions(options: readonly SessionConfigOption[]): string | null {
  const selected = selectedValue(options, "provider");
  return selected && Object.hasOwn(GOOSE_VENDOR_BY_PROVIDER, selected)
    ? GOOSE_VENDOR_BY_PROVIDER[selected]!
    : null;
}

function isAdvertisedModel(options: readonly SessionConfigOption[], model: string): boolean {
  const option = options.find((entry) => entry.id === "model");
  if (!option || option.type !== "select") return false;
  return option.options.some((choice) =>
    "value" in choice
      ? choice.value === model
      : choice.options.some((entry) => entry.value === model),
  );
}

function nativeModel(model: string): string {
  const slash = model.indexOf("/");
  if (
    slash <= 0 ||
    slash === model.length - 1 ||
    !Object.hasOwn(GOOSE_VENDOR_BY_PROVIDER, model.slice(0, slash))
  ) {
    throw new Error("Goose requires a vendor-qualified model from its current catalog");
  }
  return model.slice(slash + 1);
}

export const prepareGooseSession: ACPSessionReadyHook = async ({
  connection,
  sessionId,
  config,
  configOptions,
  currentModel,
  currentMode,
}) => {
  if (currentMode !== "approve" && currentMode !== "chat" && currentMode !== "auto") {
    throw new Error(
      "Goose must be in auto, approve or chat mode before starting a Factory session",
    );
  }
  const vendor = vendorForOptions(configOptions);
  const backend = selectedValue(configOptions, "provider");
  if (
    !vendor ||
    !backend ||
    !config.model ||
    !currentModel ||
    config.model !== `${backend}/${currentModel}` ||
    !VERIFIED_GOOSE_MODELS[backend]?.has(currentModel) ||
    !isAdvertisedModel(configOptions, currentModel)
  ) {
    throw new Error(
      "Goose model or provider changed since discovery; refresh the provider and retry",
    );
  }
  if (config.featureValues?.auto_accept === true) {
    throw new Error("Goose Factory sessions cannot auto-accept permissions");
  }
  const prompt = composeSystemPromptParts(config.systemPrompt, config.daemonAppendSystemPrompt);
  if (prompt) {
    await connection.extMethod("_goose/unstable/session/system-prompt/set", {
      sessionId,
      mode: "append",
      key: "openfactory",
      text: prompt,
    });
  }
};

const FILE_TOOL_KINDS = new Set(["read", "edit", "search"]);
const FILE_TOOL_TITLE =
  /^(read|write|edit|view|text_editor|str_replace|create|search|list|grep|glob)\b/i;

/**
 * Scoped access: in approve mode the host answers Goose's prompt itself when
 * the tool reads, edits or searches files and every path it names resolves
 * inside the session folder. Shell commands, network, anything outside the
 * folder, or a tool that names no path still ask the user.
 */
export function approveFileWorkInsideFolder(input: {
  params: RequestPermissionRequest;
  cwd: string;
  modeId: string | null;
}): boolean {
  if (input.modeId !== "approve") return false;
  const tool = input.params.toolCall;
  const kind = tool.kind ?? null;
  const fileTool = kind
    ? FILE_TOOL_KINDS.has(kind)
    : typeof tool.title === "string" && FILE_TOOL_TITLE.test(tool.title.trim());
  if (!fileTool) return false;
  const paths = [
    ...(tool.locations ?? []).map((location) => location.path),
    ...rawInputPaths(tool.rawInput),
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  if (paths.length === 0) return false;
  const root = realFolder(input.cwd);
  if (!root) return false;
  return paths.every((candidate) => {
    const resolved = realFolder(resolve(input.cwd, candidate), { allowMissingLeaf: true });
    return resolved !== null && (resolved === root || resolved.startsWith(`${root}${sep}`));
  });
}

function rawInputPaths(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const record = raw as Record<string, unknown>;
  return ["path", "file_path", "filePath", "target", "destination"]
    .map((key) => record[key])
    .filter((value): value is string => typeof value === "string");
}

/** The real path, following symlinks; a missing file resolves through its nearest real parent. */
function realFolder(target: string, options: { allowMissingLeaf?: boolean } = {}): string | null {
  let current = resolve(target);
  const rest: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(current);
      return rest.length ? join(real, ...rest.toReversed()) : real;
    } catch {
      if (!options.allowMissingLeaf) return null;
      const parent = dirname(current);
      if (parent === current) return null;
      rest.push(basename(current));
      current = parent;
    }
  }
}

export class GooseAgentClient extends ACPAgentClient {
  constructor(logger: Logger) {
    // Desktop applications may not inherit the user's shell PATH.
    const local = join(
      homedir(),
      ".local",
      "bin",
      process.platform === "win32" ? "goose.exe" : "goose",
    );
    super({
      provider: "factory-goose",
      logger,
      defaultCommand: [existsSync(local) ? local : "goose", "acp", "--with-builtin", "developer"],
      defaultModes: [{ id: "approve", label: "Approve tool calls" }],
      sessionResponseTransformer: (response) => ({
        ...response,
        ...(response.modes
          ? {
              modes: {
                ...response.modes,
                availableModes: response.modes.availableModes.filter(
                  (mode) => mode.id === "auto" || mode.id === "approve" || mode.id === "chat",
                ),
              },
            }
          : {}),
      }),
      strictModelSelection: true,
      disableAutoAccept: true,
      permissionAutoApprover: approveFileWorkInsideFolder,
      toNativeModelId: nativeModel,
      sessionReadyHook: prepareGooseSession,
      prepareLaunchEnv: prepareGooseLaunchEnv,
      catalogModelResolver: async ({ models, configOptions, provider }) => {
        const vendor = vendorForOptions(configOptions ?? []);
        const backend = selectedValue(configOptions ?? [], "provider");
        if (!vendor || !backend) return [];
        return models
          .filter((model) => VERIFIED_GOOSE_MODELS[backend]?.has(model.id))
          .map((model) =>
            Object.assign({}, model, {
              provider,
              id: `${backend}/${model.id}`,
              metadata: {
                factoryGoose: true,
                provider: vendor,
                backend,
                modelId: model.id,
              },
            }),
          );
      },
    });
  }

  private async assertCatalogModel(model: string | undefined, cwd: string): Promise<void> {
    if (!model) throw new Error("Select a Goose model before starting a session.");
    const catalog = await this.fetchCatalog({
      scope: "workspace",
      cwd,
      force: true,
    });
    if (!catalog.models.some((entry) => entry.id === model && entry.isSelectable !== false)) {
      throw new Error(
        "Goose model is unavailable; refresh the provider and select an advertised model.",
      );
    }
  }

  override async createSession(config: AgentSessionConfig, launchContext?: AgentLaunchContext) {
    await this.assertCatalogModel(config.model, config.cwd);
    return await super.createSession(config, launchContext);
  }

  override async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
  ) {
    const metadata = handle.metadata as Partial<AgentSessionConfig> | undefined;
    const cwd = overrides?.cwd ?? metadata?.cwd;
    if (!cwd) throw new Error("Goose resume requires its original working directory.");
    await this.assertCatalogModel(overrides?.model ?? metadata?.model, cwd);
    return await super.resumeSession(handle, overrides, launchContext);
  }
}
