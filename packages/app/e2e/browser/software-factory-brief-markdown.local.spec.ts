import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { openFactoryFloor, pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";
import { openCompactBoundaryFactoryFloor } from "./factory-boundary-navigation";

const execFileAsync = promisify(execFile);
const PLUGIN_ID = "software-factory";
const SETTINGS_KEY = "@openkals:app-settings";
const TAIL = "FULL_HOST_TAIL_AFTER_500: preserve every final acceptance requirement.";
const UPDATED = "FRESH_FILESYSTEM_REQUIREMENT: reread the changed authored source.";
const AUTHORED = [
  "# Recorded acceptance criteria — not executed results",
  "",
  "## Filtered export checklist",
  "",
  "- [ ] Preserve the current account filter.",
  "- [x] Authored checked requirement, not a passing test.",
  "",
  "**Given** the ledger has an active date filter.",
  "",
  "**When** the user exports the ledger.",
  "",
  "**Then** the matching records appear in `ledger.csv`.",
  "",
  "1. Preserve the selected account.",
  "2. Escape spreadsheet formulas.",
  "",
  "### Detailed boundaries",
  "",
  ...Array.from(
    { length: 10 },
    (_, index) =>
      `Recorded boundary ${index + 1}: retain the complete readable source detail without clipping.\n`,
  ),
  TAIL,
  "",
  "```markdown",
  "## Literal code heading, not another acceptance section",
  "- [ ] Literal task syntax in a fenced example",
  "```",
].join("\n");

const WORKFLOWS = [
  { label: "New Build", packId: "software-application.v1", mode: "greenfield_product" },
  { label: "PR", packId: "pull-request.v1", mode: "pull_request" },
] as const;
const CELLS = [
  {
    width: 1280,
    theme: "light",
    uiFamily: "Arial, sans-serif",
    codeFamily: '"Courier New", monospace',
    baseSize: 14,
  },
  {
    width: 390,
    theme: "dark",
    uiFamily: "Verdana, sans-serif",
    codeFamily: "monospace",
    baseSize: 18,
  },
] as const;

interface Snapshot {
  factoryId: string;
  revision: number;
  mode: string;
  status: string;
  pendingDecision: { id: string } | null;
  knowledge: {
    wiki: Array<{ id: string; blocks: Array<{ heading: string; body: string; path: string }> }>;
  };
}
interface RpcResult {
  ok: boolean;
  message: string | null;
  snapshot: Snapshot | null;
}

async function capture(page: Page, info: TestInfo, name: string) {
  const file = info.outputPath(name);
  const bytes = await page.screenshot({ path: file });
  await info.attach(name, { body: bytes, contentType: "image/png" });
  return { file, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function pluginSourceHashes(root: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  for (const file of [
    "factory-brief-reading.client.tsx",
    "factory-document-preview.client.tsx",
    "factory-wiki-bytemd.client.tsx",
    "factory-ui.client.tsx",
    "projections/factory-knowledge.shared.ts",
  ]) {
    hashes[file] = createHash("sha256")
      .update(await readFile(path.join(root, "src", file)))
      .digest("hex");
  }
  return hashes;
}

async function openBrief(page: Page, workspaceId: string): Promise<void> {
  if (page.viewportSize()?.width === 390) {
    await openCompactBoundaryFactoryFloor({ page, serverId: getServerId(), workspaceId });
  } else {
    await gotoAppShell(page);
    await waitForWorkspaceInSidebar(page, { serverId: getServerId(), workspaceId });
    await switchWorkspaceViaSidebar({ page, serverId: getServerId(), workspaceId });
    await openFactoryFloor(page);
  }
  await page.getByTestId("factory-stage-brief").click();
  await expect(page.getByTestId("factory-brief-reading")).toBeVisible();
}

test.describe("Factory Brief recorded Markdown through the real host", () => {
  test.describe.configure({ timeout: 180_000 });
  for (const workflow of WORKFLOWS) {
    test(`${workflow.label} preserves authored formatting, shared fonts and fresh filesystem sources before approval`, async ({
      page,
    }, testInfo) => {
      const daemonPort = Number(getE2EDaemonPort());
      expect(daemonPort).toBeGreaterThan(1024);
      expect(daemonPort).not.toBe(6767);
      const fixtureRoot = process.env.OPENKALS_E2E_TEMP_ROOT;
      if (!fixtureRoot) throw new Error("A disposable Factory E2E root is required");
      const pluginRoot = pairedFactoryPluginRoot();
      const workspace = await seedWorkspace({ repoPrefix: "brief-markdown-" });
      expect(workspace.repoPath.startsWith(`${await realpath(fixtureRoot)}${path.sep}`)).toBe(true);
      const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
      const previousConfig = await client.getDaemonConfig();
      const snapshots: Snapshot[] = [];
      const screenshots: Array<{ file: string; sha256: string }> = [];
      const compactGeometry: Array<{ sourceBottom: number; planningTop: number }> = [];
      const pageErrors: string[] = [];
      const productionAttempts: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("request", (request) => {
        if (/:6767\b/.test(request.url())) productionAttempts.push(request.url());
      });
      page.on("websocket", (socket) => {
        if (/:6767\b/.test(socket.url())) productionAttempts.push(socket.url());
      });
      let failure: string | null = null;
      let priorSettings: string | null = null;
      const source = path.join(workspace.repoPath, "docs/test-cases.md");
      const sourceBinding = {
        pluginRoot,
        pluginSourceSha256: await pluginSourceHashes(pluginRoot),
        pluginRevision: (
          await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: pluginRoot })
        ).stdout.trim(),
        hostRevision: (
          await execFileAsync("git", ["rev-parse", "HEAD"], {
            cwd: path.resolve(process.cwd(), "../.."),
          })
        ).stdout.trim(),
        authoredSha256: createHash("sha256").update(AUTHORED).digest("hex"),
      };
      try {
        await mkdir(path.dirname(source), { recursive: true });
        await writeFile(source, AUTHORED);
        await execFileAsync("git", ["add", "docs/test-cases.md"], { cwd: workspace.repoPath });
        await execFileAsync("git", ["commit", "-m", "record disposable acceptance criteria"], {
          cwd: workspace.repoPath,
        });
        await client.patchDaemonConfig({ pluginsEnabled: true });
        await client.installDirectoryPlugin(pluginRoot);
        const agents = async () =>
          (await workspace.client.fetchAgents({ scope: "active" })).entries.filter(
            (entry) => entry.agent.workspaceId === workspace.workspaceId,
          );
        expect(await agents()).toEqual([]);
        const result = (await client.invokePluginRpc(PLUGIN_ID, "factory.start", {
          cwd: workspace.repoPath,
          workspaceId: workspace.workspaceId,
          goal: "Review the recorded ledger export requirements before starting any workers.",
          packId: workflow.packId,
          defaultMakerProvider: "codex/gpt-5.4",
          providerPool: ["codex/gpt-5.4"],
        })) as RpcResult;
        expect(result.ok, result.message ?? "factory.start").toBe(true);
        if (!result.snapshot) throw new Error("factory.start returned no real snapshot");
        const factory = {
          cwd: workspace.repoPath,
          workspaceId: workspace.workspaceId,
          factoryId: result.snapshot.factoryId,
        };
        const snapshot = async () => {
          const response = (await client.invokePluginRpc(
            PLUGIN_ID,
            "factory.snapshot",
            factory,
          )) as RpcResult;
          expect(response.ok, response.message ?? "factory.snapshot").toBe(true);
          if (!response.snapshot) throw new Error("Missing real host snapshot");
          expect(response.snapshot).toMatchObject({
            status: "forming",
            mode: workflow.mode,
            pendingDecision: { id: "accept_plan" },
          });
          return response.snapshot;
        };
        snapshots.push(await snapshot());
        expect(await agents()).toEqual([]);
        await page.goto("/");
        priorSettings = await page.evaluate((key) => localStorage.getItem(key), SETTINGS_KEY);
        for (const cell of CELLS) {
          await page.setViewportSize({ width: cell.width, height: 1000 });
          await page.emulateMedia({ colorScheme: cell.theme });
          await page.evaluate(
            ({ key, cell: appearance }) => {
              const current = JSON.parse(localStorage.getItem(key) ?? "{}");
              localStorage.setItem(
                key,
                JSON.stringify({
                  ...current,
                  theme: appearance.theme,
                  uiFontFamily: appearance.uiFamily,
                  monoFontFamily: appearance.codeFamily,
                  uiBaseFontSize: appearance.baseSize,
                }),
              );
            },
            { key: SETTINGS_KEY, cell },
          );
          await page.reload();
          await openBrief(page, workspace.workspaceId);
          const pane = page.getByTestId("factory-brief-reading");
          const markdown = pane.locator(".markdown-body");
          await expect(markdown.locator('input[type="checkbox"]')).toHaveCount(2);
          const text = (await markdown.allTextContents()).join("\n");
          expect(text).toContain(TAIL);
          expect(text).not.toContain("**Given**");
          expect(text).not.toContain("- [x] Authored checked");
          await expect(markdown.locator("p").filter({ hasText: /^Given the ledger/ })).toHaveCount(
            1,
          );
          await expect(markdown.locator("p").filter({ hasText: /^When the user/ })).toHaveCount(1);
          await expect(markdown.locator("p").filter({ hasText: /^Then the matching/ })).toHaveCount(
            1,
          );
          await expect(markdown.locator("strong").filter({ hasText: /^Given$/ })).toHaveCount(1);
          await expect(markdown.locator("ol > li")).toHaveCount(2);
          await expect(markdown.locator("pre code")).toHaveText(
            "## Literal code heading, not another acceptance section\n- [ ] Literal task syntax in a fenced example",
          );
          for (const checkbox of await markdown.locator('input[type="checkbox"]').all())
            await expect(checkbox).toBeDisabled();
          await expect(
            pane.getByText(
              "Recorded acceptance and test specifications · results are in Verification",
              { exact: true },
            ),
          ).toHaveCount(1);
          await expect(pane.getByText("Source · docs/test-cases.md", { exact: true })).toHaveCount(
            1,
          );
          for (const element of await markdown.locator("p,strong,h3,li").all())
            await expect(element).toHaveCSS("font-family", cell.uiFamily);
          for (const element of await markdown.locator("code").all())
            await expect(element).toHaveCSS("font-family", cell.codeFamily);
          for (const mount of await pane.locator(".factory-wiki-bytemd-preview").all())
            await expect(mount).toHaveCSS("min-height", "0px");
          expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
            false,
          );
          await pane.evaluate((element) => {
            element.scrollTop = 0;
          });
          const action = page.getByTestId("factory-brief-next-action");
          await expect(action).toBeVisible();
          const actionBounds = await action.boundingBox();
          const paneBounds = await pane.boundingBox();
          if (!actionBounds || !paneBounds) throw new Error("Missing actual action geometry");
          expect(actionBounds.y - paneBounds.y).toBeLessThan(150);
          expect(actionBounds.x).toBeGreaterThanOrEqual(0);
          expect(actionBounds.x + actionBounds.width).toBeLessThanOrEqual(cell.width);
          screenshots.push(await capture(page, testInfo, `${cell.width}-${cell.theme}-top.png`));
          await markdown.locator("strong").first().scrollIntoViewIfNeeded();
          screenshots.push(
            await capture(page, testInfo, `${cell.width}-${cell.theme}-checklist.png`),
          );
          await markdown.locator("p").filter({ hasText: TAIL }).scrollIntoViewIfNeeded();
          screenshots.push(
            await capture(page, testInfo, `${cell.width}-${cell.theme}-full-tail.png`),
          );
          if (cell.width === 390) {
            const sourceBottom = await pane
              .getByText(/^Source · (?:docs\/test-cases\.md|goal)$/)
              .evaluateAll((elements) => {
                let bottom = Number.NEGATIVE_INFINITY;
                for (const element of elements)
                  bottom = Math.max(bottom, element.getBoundingClientRect().bottom);
                return bottom;
              });
            const planning = await pane
              .getByText("Planning sources", { exact: true })
              .boundingBox();
            if (!planning) throw new Error("Missing compact Planning sources geometry");
            compactGeometry.push({ sourceBottom, planningTop: planning.y });
            expect(
              planning.y,
              "Compact planning sources must start after every recorded requirement source, not overlap it",
            ).toBeGreaterThanOrEqual(sourceBottom);
          }
          expect(await readFile(source, "utf8")).toBe(AUTHORED);
          snapshots.push(await snapshot());
          expect(await agents()).toEqual([]);
        }
        await writeFile(source, `${AUTHORED}\n\n${UPDATED}\n`);
        await page.reload();
        await openBrief(page, workspace.workspaceId);
        await expect(
          page.getByTestId("factory-brief-reading").locator(".markdown-body"),
        ).toContainText([UPDATED]);
        snapshots.push(await snapshot());
        await unlink(source);
        await page.reload();
        await openBrief(page, workspace.workspaceId);
        const missing = page.getByTestId("factory-brief-reading");
        await expect(
          missing.getByText(/No acceptance or test specification recorded yet/),
        ).toBeVisible();
        await expect(missing.getByText("Source · docs/test-cases.md", { exact: true })).toHaveCount(
          0,
        );
        screenshots.push(await capture(page, testInfo, "missing-authored-source.png"));
        snapshots.push(await snapshot());
        expect(await agents()).toEqual([]);
        expect(pageErrors).toEqual([]);
        expect(productionAttempts).toEqual([]);
      } catch (error) {
        failure = String(error);
        screenshots.push(
          await capture(page, testInfo, "failure-before-cleanup.png").catch(() => ({
            file: "unavailable",
            sha256: "unavailable",
          })),
        );
        throw error;
      } finally {
        const receipt = {
          scope:
            "Actual isolated host, plugin subprocess, Git project and app. Authored disposable requirements, real forming/accept_plan Factory; not approved execution, live-provider delivery, native app or DMG proof.",
          workflow,
          daemonPort,
          sourceBinding,
          workspaceId: workspace.workspaceId,
          repoPath: workspace.repoPath,
          snapshots,
          screenshots,
          compactGeometry,
          pageErrors,
          productionAttempts,
          failure,
          passed: failure === null,
        };
        const bytes = Buffer.from(JSON.stringify(receipt, null, 2));
        await writeFile(testInfo.outputPath("full-host-brief-receipt.json"), bytes);
        await testInfo.attach("full-host-brief-receipt.json", {
          body: bytes,
          contentType: "application/json",
        });
        if (!page.isClosed())
          await page
            .evaluate(
              ({ key, previous }) => {
                if (previous === null) localStorage.removeItem(key);
                else localStorage.setItem(key, previous);
              },
              { key: SETTINGS_KEY, previous: priorSettings },
            )
            .catch(() => undefined);
        await client.removePlugin(PLUGIN_ID).catch(() => undefined);
        await client
          .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
          .catch(() => undefined);
        await client.close().catch(() => undefined);
        await workspace.cleanup();
      }
    });
  }
});
