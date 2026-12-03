import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  FACTORY_PARENT_RECEIPT,
  FACTORY_PLUGIN_ID,
  deliveredServerRel,
  exists,
  expectVerifiedOpenCodeDelivery,
  factoryReachedTerminal,
  factoryStorageRoot,
  gitShow,
  invokeFactoryRpc,
  launchCatalogSimpleApp,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  preflightFactoryIds,
  readProductCaptureCommit,
  resolveFactoryGitCommonDir,
  snapshotFactory,
  waitForFactorySnapshot,
  writeParentReceiptMarker,
} from "../support/helpers/factory-local";

const LIVE_TIMEOUT_MS = 180 * 60 * 1000;

test.describe("Software Factory Continue improving", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("Continue improving starts a linked child without overwriting parent provenance", async ({
    page,
  }, testInfo) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-f04-continue-improve-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    let factoryProjectId: string | null = null;

    try {
      await client.patchDaemonConfig({
        pluginsEnabled: true,
        providers: { codex: { enabled: false } },
      });
      await client.installDirectoryPlugin(pluginRoot);
      await pinOpenCodeClaudeSlots(client);
      const launched = await launchCatalogSimpleApp(client, {
        requestPrefix: `f04-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "focus-list-improve",
      });
      const listed = await client.fetchWorkspaces();
      factoryProjectId =
        listed.entries.find((entry) => entry.id === launched.workspaceId)?.projectId ?? null;
      const parentRef = {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
      };

      const parent = await waitForFactorySnapshot(
        client,
        parentRef,
        factoryReachedTerminal,
        70 * 60 * 1000,
        "Parent Factory did not finish before Continue improving",
      );
      await expectVerifiedOpenCodeDelivery(parent, launched.cwd);

      const captureCommit = await readProductCaptureCommit(launched.cwd);
      const serverRel = await deliveredServerRel(launched.cwd);
      const parentServer = await gitShow(launched.cwd, `${captureCommit}:${serverRel}`);
      expect(parentServer).toMatch(/createServer/);
      const gitCommonDir = await resolveFactoryGitCommonDir(launched.cwd);
      const parentReceiptPath = await writeParentReceiptMarker(gitCommonDir, launched.factoryId);

      await openWorkspaceFactoryFloor(page, launched.workspaceId);
      await page.getByRole("tablist").getByText("Agent Squad", { exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Continue improving", exact: true }),
      ).toBeVisible({ timeout: 60_000 });
      await page.getByRole("button", { name: "Continue improving", exact: true }).click();
      await expect(page.getByText("Review this continuation", { exact: true })).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.getByRole("button", { name: "Start Factory", exact: true })).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("factory-f04-linked.png"),
        fullPage: true,
      });

      const factoryIds = await preflightFactoryIds(client, launched.cwd, launched.workspaceId);
      expect(factoryIds).toContain(launched.factoryId);
      const childId = factoryIds.find((id) => id !== launched.factoryId);
      if (!childId) {
        throw new Error("Continue improving did not create a linked Factory");
      }
      const childRef = {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: childId,
      };
      const linked = await snapshotFactory(client, childRef);
      expect(linked).toMatchObject({
        factoryId: childId,
        linkedFromFactoryId: launched.factoryId,
        status: "forming",
        pendingDecision: { id: "accept_plan" },
      });
      expect(await readFile(parentReceiptPath, "utf8")).toBe(FACTORY_PARENT_RECEIPT);
      expect(await gitShow(launched.cwd, `${captureCommit}:${serverRel}`)).toBe(parentServer);
      expect(
        await exists(path.join(factoryStorageRoot(gitCommonDir, childId), "receipts", "old.json")),
      ).toBe(false);

      const stale = await invokeFactoryRpc(client, "factory.command", {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
        command: {
          id: "stale-continue",
          expectedRevision: parent.revision - 1,
          kind: "continue_improving",
        },
      });
      expect(stale).toMatchObject({ ok: false, code: "stale_revision" });
      const retried = await invokeFactoryRpc(client, "factory.command", {
        cwd: launched.cwd,
        workspaceId: launched.workspaceId,
        factoryId: launched.factoryId,
        command: {
          id: `cmd_continue_improving_${launched.factoryId}_${parent.revision}`,
          expectedRevision: parent.revision,
          kind: "continue_improving",
        },
      });
      expect(retried.ok).toBe(true);
      expect(retried.snapshot?.factoryId).toBe(childId);

      await page.getByRole("button", { name: "Start Factory", exact: true }).click();
      const child = await waitForFactorySnapshot(
        client,
        childRef,
        factoryReachedTerminal,
        90 * 60 * 1000,
        "Linked Factory did not finish after Start Factory",
      );
      await expectVerifiedOpenCodeDelivery(child, launched.cwd);
      await page.screenshot({
        path: testInfo.outputPath("factory-f04-child-verified.png"),
        fullPage: true,
      });

      const parentAfter = await snapshotFactory(client, parentRef);
      expect(parentAfter).toMatchObject({
        factoryId: launched.factoryId,
        status: "verified",
        deliveryLabel: "verified",
        error: null,
      });
      expect(parentAfter.runReport).toEqual(parent.runReport);
      expect(await gitShow(launched.cwd, `${captureCommit}:${serverRel}`)).toBe(parentServer);
      expect(await readFile(parentReceiptPath, "utf8")).toBe(FACTORY_PARENT_RECEIPT);
    } finally {
      if (factoryProjectId) {
        await client.removeProject(factoryProjectId).catch(() => undefined);
      }
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
    }
  });
});
