import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import {
  installAcpCatalogProvider,
  openAddProviderArea,
  openSettingsHost,
  openSettingsHostSection,
} from "../support/helpers/settings";

const ACP_PROVIDER = {
  id: "auggie",
  name: "Auggie CLI",
};

interface ProviderCatalogDaemonClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  patchDaemonConfig(config: { removeProviders?: string[] }): Promise<unknown>;
  getDaemonConfig(): Promise<{ config: { providers?: Record<string, unknown> } }>;
}

const FACTORY_ACTION_FILLS = ["rgb(245, 197, 24)", "rgb(255, 90, 31)"];
const TC115_SOURCE_FILES = [
  "packages/app/src/data/acp-provider-catalog.ts",
  "packages/app/src/components/provider-icon-assets.ts",
  "packages/app/src/components/provider-icons.ts",
  "packages/app/e2e/browser/acp-provider-catalog.spec.ts",
] as const;

async function sha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

async function makeTc115Manifest() {
  const root = path.resolve(__dirname, "../../../..");
  return {
    requirement: "TC-115",
    completed: false,
    failure: null as string | null,
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        TC115_SOURCE_FILES.map(async (file) => [file, await sha256(path.join(root, file))]),
      ),
    ),
    boundary: {
      daemonPort: Number(getE2EDaemonPort()),
      daemonHome: process.env.E2E_OPENKALS_HOME ?? "",
      provider: ACP_PROVIDER,
    },
    catalog: null as null | {
      visibleText: string | null;
      genericIcon: boolean;
      backgroundColor: string;
      screenshot: string;
      screenshotSha256: string;
    },
    installed: null as null | {
      accessibleName: string | null;
      genericIcon: boolean;
      backgroundColor: string;
      screenshot: string;
      screenshotSha256: string;
    },
    cleanup: {
      providerAbsentBefore: false,
      providerPresentAfterInstall: false,
      providerAbsentAfterRemoval: false,
      daemonLog: null as null | { path: string; sha256: string },
      errors: [] as string[],
    },
  };
}

async function captureTc115Screenshot(page: Page, testInfo: TestInfo, name: string) {
  const screenshot = testInfo.outputPath(`${name}.png`);
  const bytes = await page.screenshot({ path: screenshot, fullPage: true });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
  return { path: screenshot, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function expectNeutralProviderRow(row: Locator): Promise<string> {
  const backgroundColor = await row.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  expect(FACTORY_ACTION_FILLS).not.toContain(backgroundColor);
  return backgroundColor;
}

test.describe("ACP provider catalog", () => {
  test("adds a catalog provider from settings", async ({ page }, testInfo) => {
    const manifest = await makeTc115Manifest();
    let client: ProviderCatalogDaemonClient | null = null;
    let failure: unknown = null;
    try {
      expect(manifest.boundary.daemonPort).not.toBe(6767);
      if (!manifest.boundary.daemonHome) throw new Error("Isolated daemon home is unavailable");
      client = await connectDaemonClient<ProviderCatalogDaemonClient>({
        clientIdPrefix: "provider-catalog-e2e",
      });
      manifest.cleanup.providerAbsentBefore = !(await client.getDaemonConfig()).config.providers?.[
        ACP_PROVIDER.id
      ];
      expect(manifest.cleanup.providerAbsentBefore).toBe(true);

      await gotoAppShell(page);
      await openSettings(page);
      await openSettingsHost(page, getServerId());
      await openSettingsHostSection(page, getServerId(), "providers");
      await openAddProviderArea(page);

      await page.getByRole("textbox", { name: "Search providers" }).fill(ACP_PROVIDER.name);
      const catalogRow = page.getByTestId(`provider-catalog-row-${ACP_PROVIDER.id}`);
      await expect(catalogRow).toBeVisible();
      const catalogProviderText = catalogRow.getByText(ACP_PROVIDER.name, { exact: true });
      await expect(catalogProviderText).toBeVisible();
      const catalogVisibleText = await catalogProviderText.textContent();
      await expect(catalogRow.locator('svg[data-testid="provider-icon-generic"]')).toBeVisible();
      const catalogBackground = await expectNeutralProviderRow(catalogRow);

      const catalogScreenshot = await captureTc115Screenshot(
        page,
        testInfo,
        "provider-picker-catalog",
      );
      manifest.catalog = {
        visibleText: catalogVisibleText,
        genericIcon: true,
        backgroundColor: catalogBackground,
        screenshot: catalogScreenshot.path,
        screenshotSha256: catalogScreenshot.sha256,
      };

      await installAcpCatalogProvider(page, ACP_PROVIDER.name);
      manifest.cleanup.providerPresentAfterInstall = Boolean(
        (await client.getDaemonConfig()).config.providers?.[ACP_PROVIDER.id],
      );
      expect(manifest.cleanup.providerPresentAfterInstall).toBe(true);
      const installedRow = page.getByRole("button", {
        name: new RegExp(`^${ACP_PROVIDER.name} provider details · .+$`),
      });
      await expect(installedRow).toBeVisible();
      await expect(installedRow.locator('svg[data-testid="provider-icon-generic"]')).toBeVisible();
      const installedBackground = await expectNeutralProviderRow(installedRow);

      const installedScreenshot = await captureTc115Screenshot(
        page,
        testInfo,
        "provider-picker-installed",
      );
      manifest.installed = {
        accessibleName: await installedRow.getAttribute("aria-label"),
        genericIcon: true,
        backgroundColor: installedBackground,
        screenshot: installedScreenshot.path,
        screenshotSha256: installedScreenshot.sha256,
      };
    } catch (error) {
      failure = error;
      manifest.failure = String(error);
    } finally {
      async function clean(label: string, action: () => Promise<void>): Promise<void> {
        try {
          await action();
        } catch (error) {
          manifest.cleanup.errors.push(`${label}: ${String(error)}`);
        }
      }
      if (client) {
        await clean("remove temporary provider", async () => {
          await client!.patchDaemonConfig({ removeProviders: [ACP_PROVIDER.id] });
        });
        await clean("close initial client", () => client!.close());
        await clean("verify provider removal through fresh client", async () => {
          const freshClient = await connectDaemonClient<ProviderCatalogDaemonClient>({
            clientIdPrefix: "provider-catalog-cleanup-e2e",
          });
          try {
            manifest.cleanup.providerAbsentAfterRemoval = !(await freshClient.getDaemonConfig())
              .config.providers?.[ACP_PROVIDER.id];
            expect(manifest.cleanup.providerAbsentAfterRemoval).toBe(true);
          } finally {
            await freshClient.close();
          }
        });
      }
      await clean("retain isolated daemon log", async () => {
        const logPath = testInfo.outputPath("tc-115-isolated-daemon.log");
        await copyFile(path.join(manifest.boundary.daemonHome, "daemon.log"), logPath);
        manifest.cleanup.daemonLog = { path: logPath, sha256: await sha256(logPath) };
        await testInfo.attach("tc-115-isolated-daemon-log", {
          path: logPath,
          contentType: "text/plain",
        });
      });
      manifest.completed =
        failure === null &&
        manifest.catalog !== null &&
        manifest.installed !== null &&
        manifest.cleanup.providerAbsentBefore &&
        manifest.cleanup.providerPresentAfterInstall &&
        manifest.cleanup.providerAbsentAfterRemoval &&
        manifest.cleanup.daemonLog !== null &&
        manifest.cleanup.errors.length === 0;
      const manifestPath = testInfo.outputPath("tc-115-provider-catalog-completion.json");
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      await testInfo.attach("tc-115-provider-catalog-completion", {
        path: manifestPath,
        contentType: "application/json",
      });
    }
    if (failure) throw failure;
    expect(manifest.completed, manifest.cleanup.errors.join("\n")).toBe(true);
  });
});
