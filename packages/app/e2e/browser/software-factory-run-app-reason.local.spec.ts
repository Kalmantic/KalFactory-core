import { createHash } from "node:crypto";
import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort, wsRoutePatternForPort } from "../support/helpers/daemon-port";
import {
  FACTORY_PLUGIN_ID,
  openFactoryFloor,
  pairedFactoryPluginRoot,
} from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const BLOCKED_REASON = "Unlocks after a crash-free prove.";

function sessionMessage(raw: string | Buffer): Record<string, unknown> | null {
  try {
    const envelope = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")) as {
      type?: string;
      message?: Record<string, unknown>;
    };
    return envelope.type === "session" ? (envelope.message ?? null) : null;
  } catch {
    return null;
  }
}

test("Factory Output explains its disabled Run app action", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const pluginRoot = pairedFactoryPluginRoot();
  await access(path.join(pluginRoot, "openkals-plugin.json"));
  const workspace = await seedWorkspace({ repoPrefix: "factory-run-app-reason-" });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previousConfig = await client.getDaemonConfig();
  const factorySnapshotRequests = new Set<string>();
  let snapshotRewrites = 0;
  let runRequests = 0;
  const captures: Array<{
    theme: "light" | "dark";
    width: number;
    accessibleName: string | null;
    screenshotSha256: string;
  }> = [];

  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pluginRoot);
    const started = (await client.invokePluginRpc(FACTORY_PLUGIN_ID, "factory.start", {
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      goal: "Build a tiny accessible status page.",
      packId: "software-application.v1",
      defaultMakerProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4"],
    })) as {
      ok: boolean;
      message: string | null;
      snapshot: { status: string; runnable?: { startCommand?: string[] } | null } | null;
    };
    if (!started.ok || !started.snapshot) {
      throw new Error(started.message ?? "factory.start returned no snapshot");
    }
    expect(started.snapshot.status).toBe("forming");
    expect(started.snapshot.runnable?.startCommand ?? []).toEqual([]);

    // The real daemon owns the Factory record. Only this browser's public
    // factory.snapshot response is projected to a stopped-but-not-runnable
    // state so Output is reachable without a provider run or daemon mutation.
    await page.routeWebSocket(wsRoutePatternForPort(getE2EDaemonPort()), (browserSocket) => {
      const daemonSocket = browserSocket.connectToServer();
      browserSocket.onMessage((raw) => {
        const message = sessionMessage(raw);
        if (
          message?.type === "plugin.rpc.invoke.request" &&
          message.pluginId === FACTORY_PLUGIN_ID
        ) {
          if (message.method === "factory.snapshot") {
            factorySnapshotRequests.add(String(message.requestId));
          }
          if (message.method === "factory.run") runRequests += 1;
        }
        daemonSocket.send(raw);
      });
      daemonSocket.onMessage((raw) => {
        const envelope = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")) as {
          type?: string;
          message?: {
            type?: string;
            payload?: {
              requestId?: string;
              output?: { snapshot?: Record<string, unknown> | null };
            };
          };
        };
        const message = envelope.type === "session" ? envelope.message : null;
        const payload = message?.payload;
        if (
          message?.type === "plugin.rpc.invoke.response" &&
          payload?.requestId &&
          factorySnapshotRequests.delete(payload.requestId) &&
          payload.output?.snapshot
        ) {
          payload.output.snapshot = {
            ...payload.output.snapshot,
            status: "archived",
            deliveryLabel: null,
            pendingDecision: null,
          };
          snapshotRewrites += 1;
          browserSocket.send(JSON.stringify(envelope));
          return;
        }
        browserSocket.send(raw);
      });
    });

    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: theme });
      await gotoAppShell(page);
      await waitForWorkspaceInSidebar(page, {
        serverId: getServerId(),
        workspaceId: workspace.workspaceId,
      });
      await switchWorkspaceViaSidebar({
        page,
        serverId: getServerId(),
        workspaceId: workspace.workspaceId,
      });
      await openFactoryFloor(page);
      await page.getByRole("tab", { name: "Output", exact: true }).click();

      const action = page.getByRole("button", { name: /Start this app/ });
      await expect(action).toBeDisabled();
      await expect(page.getByText(BLOCKED_REASON, { exact: true })).toBeVisible();
      await expect(action).toHaveAccessibleName(`Start this app — ${BLOCKED_REASON}`);
      await action.click({ force: true });
      await page.evaluate(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
      expect(runRequests).toBe(0);
      const screenshot = await page.screenshot({
        path: testInfo.outputPath(`run-app-${theme}.png`),
      });
      captures.push({
        theme,
        width: 1280,
        accessibleName: await action.getAttribute("aria-label"),
        screenshotSha256: createHash("sha256").update(screenshot).digest("hex"),
      });
    }

    await writeFile(
      testInfo.outputPath("run-app-disabled-reason.json"),
      `${JSON.stringify({ daemonPort: getE2EDaemonPort(), pluginRoot, snapshotRewrites, runRequests, captures }, null, 2)}\n`,
    );
    expect(snapshotRewrites).toBeGreaterThanOrEqual(2);
  } finally {
    await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close().catch(() => undefined);
    await workspace.cleanup().catch(() => undefined);
  }
});
