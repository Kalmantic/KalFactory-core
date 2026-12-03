import type {
  ScheduleAutomation,
  ScheduleExecutionResult,
  StoredSchedule,
} from "@openkals/protocol/schedule/types";

export const FACTORY_AUTOMATION_PLUGIN_ID = "software-factory";

export interface FactoryAutomationRpcResult {
  ok: boolean;
  skipped: boolean;
  message: string | null;
}

export function normalizeScheduleAutomation(
  value: ScheduleAutomation | null | undefined,
): ScheduleAutomation | undefined {
  if (!value) {
    return undefined;
  }
  const priorityPrUrls = value.priorityPrUrls
    ?.map((url) => url.trim())
    .filter((url) => url.length > 0);
  return {
    kind: value.kind,
    ...(priorityPrUrls && priorityPrUrls.length > 0 ? { priorityPrUrls } : {}),
  };
}

export function parseFactoryAutomationRpcResult(value: unknown): FactoryAutomationRpcResult {
  if (typeof value !== "object" || value === null) {
    throw new Error("Factory plugin returned an invalid Auto result");
  }
  const record = value as {
    ok?: unknown;
    skipped?: unknown;
    message?: unknown;
  };
  if (typeof record.ok !== "boolean") {
    throw new Error("Factory plugin returned an invalid Auto result");
  }
  return {
    ok: record.ok,
    skipped: record.skipped === true,
    message: typeof record.message === "string" ? record.message : null,
  };
}

export async function runFactoryAutomationSchedule(input: {
  schedule: StoredSchedule;
  invokePluginRpc: (pluginId: string, method: string, payload: unknown) => Promise<unknown>;
}): Promise<ScheduleExecutionResult> {
  const automation = normalizeScheduleAutomation(input.schedule.automation);
  if (!automation) {
    throw new Error(`Schedule ${input.schedule.id} has no Factory automation`);
  }
  if (input.schedule.target.type !== "new-agent") {
    throw new Error("Auto PR and Auto Factory need a project");
  }
  const config = input.schedule.target.config;
  const method = automation.kind === "auto-pr" ? "factory.auto_pr" : "factory.auto_factory";
  const defaultMakerProvider = formatMakerProvider(config.provider, config.model);
  const result = parseFactoryAutomationRpcResult(
    await input.invokePluginRpc(FACTORY_AUTOMATION_PLUGIN_ID, method, {
      cwd: config.cwd,
      goal: input.schedule.prompt,
      ...(defaultMakerProvider ? { defaultMakerProvider } : {}),
      ...(automation.kind === "auto-pr" && automation.priorityPrUrls
        ? { priorityPrUrls: automation.priorityPrUrls }
        : {}),
    }),
  );
  if (!result.ok) {
    throw new Error(result.message ?? "Factory automation failed");
  }
  return {
    agentId: null,
    output: result.message,
  };
}

function formatMakerProvider(provider: string, model: string | undefined): string | null {
  const trimmedProvider = provider.trim();
  const trimmedModel = model?.trim() ?? "";
  if (!trimmedProvider || !trimmedModel) {
    return null;
  }
  const ref = `${trimmedProvider}/${trimmedModel}`;
  // Factory bindings are provider/model, and OpenCode hosted models add a segment
  // (opencode/opencode/deepseek-v4-flash). A two-segment check drops those pins.
  if (!/^[^/\s]+\/[^/\s]+(?:\/[^/\s]+)*$/.test(ref)) {
    return null;
  }
  return ref;
}
