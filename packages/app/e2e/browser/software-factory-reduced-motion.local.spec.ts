import { randomUUID } from "node:crypto";
import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { buildCreateAgentPreferences, buildSeededHost } from "../support/helpers/daemon-registry";
import { wsRoutePatternForPort } from "../support/helpers/daemon-port";
import { FACTORY_PLUGIN_ID, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

type WebSocketMessage = string | Buffer;

interface MotionObservation {
  barPositions: string[];
  pulseOpacities: string[];
}

function sessionMessage(message: WebSocketMessage): Record<string, unknown> | null {
  const raw = typeof message === "string" ? message : message.toString("utf8");
  try {
    const envelope = JSON.parse(raw) as { type?: unknown; message?: unknown };
    if (envelope.type !== "session" || typeof envelope.message !== "object") return null;
    return envelope.message as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function holdFactoryBuildNowRequest(
  page: Page,
  port: number,
): Promise<{ requestSeen: Promise<void> }> {
  let resolveRequest!: () => void;
  const requestSeen = new Promise<void>((resolve) => {
    resolveRequest = resolve;
  });

  await page.routeWebSocket(wsRoutePatternForPort(String(port)), (browserSocket) => {
    const daemonSocket = browserSocket.connectToServer();
    browserSocket.onMessage((message) => {
      const request = sessionMessage(message);
      if (
        request?.type === "plugin.rpc.invoke.request" &&
        request.pluginId === FACTORY_PLUGIN_ID &&
        request.method === "factory.intake.build_now"
      ) {
        resolveRequest();
        return;
      }
      daemonSocket.send(message);
    });
    daemonSocket.onMessage((message) => browserSocket.send(message));
  });

  return { requestSeen };
}

async function observeProgressMotion(
  progress: Locator,
  durationMs = 1_600,
): Promise<MotionObservation> {
  return progress.evaluate(async (root, duration) => {
    const track = root.querySelector<HTMLElement>('[data-testid="factory-prepare-bar"]');
    const badge = root.querySelector<HTMLElement>('[data-testid="factory-prepare-working"]');
    const bar = track?.firstElementChild;
    const dot = badge?.firstElementChild;
    if (!(bar instanceof HTMLElement) || !(dot instanceof HTMLElement)) {
      throw new Error("Factory progress motion elements were not rendered");
    }

    const barPositions = new Set<string>();
    const pulseOpacities = new Set<string>();
    const startedAt = performance.now();
    await new Promise<void>((resolve) => {
      const sample = () => {
        const barStyle = getComputedStyle(bar);
        const dotStyle = getComputedStyle(dot);
        barPositions.add(`${barStyle.left}|${barStyle.transform}`);
        pulseOpacities.add(Number(dotStyle.opacity).toFixed(3));
        if (performance.now() - startedAt >= duration) {
          resolve();
          return;
        }
        requestAnimationFrame(sample);
      };
      sample();
    });

    return {
      barPositions: [...barPositions],
      pulseOpacities: [...pulseOpacities],
    };
  }, durationMs);
}

async function prefersReducedMotion(page: Page): Promise<boolean> {
  return page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
}

test.describe("Software Factory reduced motion", () => {
  test.describe.configure({ timeout: 240_000 });

  test("keeps Just build progress meaningful while stopping continuous motion", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const serverId = `srv_factory_motion_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const daemon = await startIsolatedHostDaemon(serverId);
    const workspace = await seedWorkspace({
      repoPrefix: "factory-reduced-motion-",
      port: daemon.port,
    });
    const client = await connectNewWorkspaceDaemonClient({ port: daemon.port, ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const buildNowGate = await holdFactoryBuildNowRequest(page, daemon.port);

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(
      ({ host, preferences }) => {
        localStorage.setItem("@openkals:e2e", "1");
        localStorage.setItem("@openkals:daemon-registry", JSON.stringify([host]));
        localStorage.removeItem("@openkals:settings");
        localStorage.setItem("@openkals:create-agent-preferences", JSON.stringify(preferences));
      },
      {
        host: buildSeededHost({
          serverId,
          endpoint: `127.0.0.1:${daemon.port}`,
          label: "Factory reduced-motion host",
          nowIso: new Date().toISOString(),
        }),
        preferences: buildCreateAgentPreferences(),
      },
    );

    try {
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(pluginRoot);

      await gotoAppShell(page);
      await waitForSidebarHydration(page);
      await page.getByTestId("sidebar-new").click();
      const newFactory = page.getByTestId("plugin-sidebar-software-factory-factory");
      await expect(newFactory).toBeVisible({ timeout: 30_000 });
      await newFactory.click();
      await expect(page.getByTestId("factory-new-default")).toBeVisible({ timeout: 30_000 });

      await page.getByRole("textbox", { name: "Project name" }).fill("MotionProof");
      await page.getByRole("textbox", { name: "Save in" }).fill("/tmp/openkals-motion-proof");
      await page
        .getByRole("textbox", { name: "Factory goal" })
        .fill("Build a small status board with accessible progress feedback");
      await page.getByTestId("factory-just-build").click();
      await buildNowGate.requestSeen;

      const progress = page.getByTestId("factory-just-build-progress");
      await expect(progress).toBeVisible();
      await expect(progress.getByText("Creating your Factory", { exact: true })).toBeVisible();
      await expect(progress.getByText("Working", { exact: true })).toBeVisible();
      await expect(progress.getByTestId("factory-prepare-activity")).toHaveText(
        "Creating the Factory project",
      );
      await expect(progress.getByTestId("factory-prepare-bar")).toHaveAccessibleName(
        "Creating the Factory project",
      );
      await expect(progress.getByLabel("Create Factory: in progress")).toBeVisible();
      await expect(progress.getByLabel("Start planner: next")).toBeVisible();
      await expect(progress.getByLabel("Write Factory brief: next")).toBeVisible();
      await expect(progress.getByLabel("Open Agent Squad: next")).toBeVisible();
      await expect(progress.getByTestId("factory-prepare-spinner")).toBeVisible();

      const normalMotion = await observeProgressMotion(progress);
      expect(normalMotion.barPositions.length).toBeGreaterThan(1);
      expect(normalMotion.pulseOpacities.length).toBeGreaterThan(1);
      const elapsedBeforeReduction = await progress
        .getByTestId("factory-prepare-elapsed")
        .getAttribute("aria-label");

      const normalScreenshot = testInfo.outputPath("factory-progress-normal-motion.png");
      await page.screenshot({ path: normalScreenshot, fullPage: true });
      await testInfo.attach("Factory progress normal-motion control", {
        path: normalScreenshot,
        contentType: "image/png",
      });

      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect.poll(() => prefersReducedMotion(page)).toBe(true);
      await expect(progress.getByTestId("factory-prepare-spinner")).toHaveCount(0);

      const reducedMotion = await observeProgressMotion(progress);
      expect(reducedMotion.barPositions).toHaveLength(1);
      expect(reducedMotion.pulseOpacities).toHaveLength(1);

      await expect(progress).toBeVisible();
      await expect(progress.getByText("Working", { exact: true })).toBeVisible();
      await expect(progress.getByTestId("factory-prepare-activity")).toHaveText(
        "Creating the Factory project",
      );
      await expect(progress.getByTestId("factory-prepare-bar")).toHaveAccessibleName(
        "Creating the Factory project",
      );
      await expect
        .poll(() => progress.getByTestId("factory-prepare-elapsed").getAttribute("aria-label"))
        .not.toBe(elapsedBeforeReduction);

      const reducedScreenshot = testInfo.outputPath("factory-progress-reduced-motion.png");
      await page.screenshot({ path: reducedScreenshot, fullPage: true });
      await testInfo.attach("Factory progress reduced motion", {
        path: reducedScreenshot,
        contentType: "image/png",
      });

      const evidence = {
        capturedAt: new Date().toISOString(),
        daemonPort: daemon.port,
        pluginRoot,
        requestBoundary: "factory.intake.build_now held before provider execution",
        runtimePreferenceChange: true,
        normalMotion,
        reducedMotion,
        elapsedBeforeReduction,
        elapsedAfterReduction: await progress
          .getByTestId("factory-prepare-elapsed")
          .getAttribute("aria-label"),
        screenshots: [normalScreenshot, reducedScreenshot],
      };
      const manifestPath = testInfo.outputPath("factory-reduced-motion-evidence.json");
      await writeFile(manifestPath, `${JSON.stringify(evidence, null, 2)}\n`);
      await testInfo.attach("Factory reduced-motion evidence", {
        path: manifestPath,
        contentType: "application/json",
      });
    } finally {
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
      await daemon.close().catch(() => undefined);
    }
  });
});
