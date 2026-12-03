import path from "node:path";

export interface FactoryBoundaryCodexConfigClient {
  patchDaemonConfig(input: Record<string, unknown>): Promise<unknown>;
}

export function scriptedFactoryCodexCommand(openkalsHome: string): string[] {
  return [process.execPath, path.join(openkalsHome, "fixtures", "fake-leaking-codex.cjs")];
}

export async function configureNativeFactoryCodex(
  client: FactoryBoundaryCodexConfigClient,
): Promise<void> {
  await client.patchDaemonConfig({ removeProviders: ["codex"] });
}

export async function configureScriptedFactoryCodex(
  client: FactoryBoundaryCodexConfigClient,
  input: { openkalsHome: string; enabled: boolean },
): Promise<void> {
  await client.patchDaemonConfig({
    providers: {
      codex: {
        command: scriptedFactoryCodexCommand(input.openkalsHome),
        enabled: input.enabled,
      },
    },
  });
}

export async function restoreDisabledScriptedFactoryCodex(
  client: FactoryBoundaryCodexConfigClient,
  openkalsHome: string,
  primaryError: unknown,
): Promise<unknown> {
  try {
    await configureScriptedFactoryCodex(client, { openkalsHome, enabled: false });
    return primaryError;
  } catch (restoreError) {
    if (primaryError === undefined) return restoreError;
    return new AggregateError(
      [primaryError, restoreError],
      "Factory test and scripted Codex restoration both failed",
    );
  }
}
