import { expect, test } from "@playwright/test";
import {
  restoreDisabledScriptedFactoryCodex,
  scriptedFactoryCodexCommand,
  configureNativeFactoryCodex,
  configureScriptedFactoryCodex,
  type FactoryBoundaryCodexConfigClient,
} from "./factory-boundary-codex-mode";

class ConfigClient implements FactoryBoundaryCodexConfigClient {
  readonly patches: Record<string, unknown>[] = [];

  constructor(private readonly failure?: Error) {}

  async patchDaemonConfig(input: Record<string, unknown>): Promise<unknown> {
    this.patches.push(input);
    if (this.failure) throw this.failure;
    return { ok: true };
  }
}

const openkalsHome = "/tmp/factory-boundary-home";

test("native Codex removes the scripted provider override through public config", async () => {
  const client = new ConfigClient();

  await configureNativeFactoryCodex(client);

  expect(client.patches).toEqual([{ removeProviders: ["codex"] }]);
});

for (const enabled of [false, true]) {
  test(`scripted Codex installs the exact fake command with enabled=${String(enabled)}`, async () => {
    const client = new ConfigClient();

    await configureScriptedFactoryCodex(client, { openkalsHome, enabled });

    expect(client.patches).toEqual([
      {
        providers: {
          codex: {
            command: scriptedFactoryCodexCommand(openkalsHome),
            enabled,
          },
        },
      },
    ]);
  });
}

test("cleanup restores disabled scripted Codex after successful setup", async () => {
  const client = new ConfigClient();

  await expect(
    restoreDisabledScriptedFactoryCodex(client, openkalsHome, undefined),
  ).resolves.toBeUndefined();
  expect(client.patches).toEqual([
    {
      providers: {
        codex: {
          command: scriptedFactoryCodexCommand(openkalsHome),
          enabled: false,
        },
      },
    },
  ]);
});

test("cleanup reports a standalone scripted Codex restoration failure", async () => {
  const restoreError = new Error("config unavailable");
  const client = new ConfigClient(restoreError);

  await expect(restoreDisabledScriptedFactoryCodex(client, openkalsHome, undefined)).resolves.toBe(
    restoreError,
  );
});

test("cleanup preserves both the primary and scripted Codex restoration failures", async () => {
  const primaryError = new Error("Factory assertion failed");
  const restoreError = new Error("config unavailable");
  const client = new ConfigClient(restoreError);

  const result = await restoreDisabledScriptedFactoryCodex(client, openkalsHome, primaryError);

  expect(result).toBeInstanceOf(AggregateError);
  expect((result as AggregateError).errors).toEqual([primaryError, restoreError]);
});
