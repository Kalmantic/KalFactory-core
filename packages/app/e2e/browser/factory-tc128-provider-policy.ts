import {
  FACTORY_PLUGIN_ID,
  type FactoryPluginClient,
  type FactorySettingsResult,
  factoryMakerProviderOverride,
  requireOk,
} from "../support/helpers/factory-local";

const OPENCODE_GO_PREFIX = "opencode/opencode-go/";

function isExactOpenCodeGoBinding(binding: string): boolean {
  return binding.startsWith(OPENCODE_GO_PREFIX) && binding.length > OPENCODE_GO_PREFIX.length;
}

export interface Tc128PlannerAgentBinding {
  provider: string;
  model: string;
}

export interface Tc128CodexSlotPolicy {
  enableCodex: () => Promise<void>;
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  wait?: (delayMs: number) => Promise<void>;
}

async function readFactorySettings(client: FactoryPluginClient): Promise<FactorySettingsResult> {
  return requireOk(
    (await client.invokePluginRpc(
      FACTORY_PLUGIN_ID,
      "factory.settings.get",
      {},
    )) as FactorySettingsResult,
    "factory.settings.get",
  );
}

export function selectTc128PlannerBinding(
  liveProviders: readonly { provider: string }[],
  environment: { E2E_FACTORY_MAKER_PROVIDER?: string } = {
    E2E_FACTORY_MAKER_PROVIDER: process.env.E2E_FACTORY_MAKER_PROVIDER,
  },
): string {
  const exactGoBindings = [
    ...new Set(liveProviders.map((item) => item.provider).filter(isExactOpenCodeGoBinding)),
  ].sort((left, right) => left.localeCompare(right));
  const override = factoryMakerProviderOverride(environment);
  if (override) {
    if (!isExactOpenCodeGoBinding(override)) {
      throw new Error(
        `TC-128 planner override must be an exact opencode/opencode-go/* binding, got ${override}.`,
      );
    }
    if (!exactGoBindings.includes(override)) {
      throw new Error(
        `TC-128 OpenCode Go planner override ${override} is absent from the live Factory catalog.`,
      );
    }
    return override;
  }
  const selected = exactGoBindings[0];
  if (!selected) {
    throw new Error("TC-128 requires a live opencode/opencode-go/* planner binding.");
  }
  return selected;
}

export async function readTc128PlannerBinding(
  client: FactoryPluginClient,
  environment: { E2E_FACTORY_MAKER_PROVIDER?: string } = {
    E2E_FACTORY_MAKER_PROVIDER: process.env.E2E_FACTORY_MAKER_PROVIDER,
  },
): Promise<string> {
  const settings = await readFactorySettings(client);
  return selectTc128PlannerBinding(settings.liveProviders, environment);
}

export function requireTc128PlannerBinding(
  planner: Tc128PlannerAgentBinding,
  expectedBinding: string,
): string {
  const provider = planner.provider.trim();
  const model = planner.model.trim();
  if (provider !== "opencode") {
    throw new Error(
      `TC-128 successful planner provider must be exactly opencode, got ${provider}.`,
    );
  }
  if (!model.startsWith("opencode-go/") || model.length === "opencode-go/".length) {
    throw new Error(
      `TC-128 successful planner model must be an exact nonblank opencode-go/* model, got ${model}.`,
    );
  }
  const actualBinding = `${provider}/${model}`;
  if (actualBinding !== expectedBinding) {
    throw new Error(
      `TC-128 successful planner binding ${actualBinding} does not match selected ${expectedBinding}.`,
    );
  }
  return actualBinding;
}

export async function pinTc128CodexOpenCodeSlots(
  client: FactoryPluginClient,
  checkerProvider: string,
  policy: Tc128CodexSlotPolicy,
): Promise<{ codex: string; checker: string }> {
  if (!isExactOpenCodeGoBinding(checkerProvider)) {
    throw new Error(
      `TC-128 Checker must reuse an exact OpenCode Go planner, got ${checkerProvider}.`,
    );
  }
  await policy.enableCodex();
  const timeoutMs = policy.timeoutMs ?? 60_000;
  const pollIntervalMs = policy.pollIntervalMs ?? 1_000;
  const now = policy.now ?? Date.now;
  const wait = policy.wait ?? ((delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)));
  const deadline = now() + timeoutMs;
  let attempts = 0;
  while (now() < deadline) {
    attempts += 1;
    const settings = await readFactorySettings(client);
    if (!settings.liveProviders.some((item) => item.provider === checkerProvider)) {
      throw new Error(
        `TC-128 successful planner binding ${checkerProvider} is no longer present in the live Factory catalog.`,
      );
    }
    const codex = settings.liveProviders.find((item) => item.provider.startsWith("codex/"));
    if (!codex) {
      await wait(pollIntervalMs);
      continue;
    }
    requireOk(
      (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.settings.set", {
        maxParallelInstances: 1,
        slots: [{ makerProvider: codex.provider, checkerProvider }],
      })) as FactorySettingsResult,
      "factory.settings.set",
    );
    return { codex: codex.provider, checker: checkerProvider };
  }
  throw new Error(
    `Scripted Codex provider did not become ready after ${String(attempts)} public catalog checks.`,
  );
}
