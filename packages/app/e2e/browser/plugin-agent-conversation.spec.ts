import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { closeMobileAgentSidebar } from "../support/helpers/sidebar";
import {
  switchWorkspaceViaSidebar,
  waitForWorkspaceInSidebar,
} from "../support/helpers/workspace-ui";

const PLUGIN_ID = "agent-conversation-e2e";
const WIDE_VIEWPORT = { width: 1280, height: 900 };
const COMPACT_VIEWPORT = { width: 390, height: 844 };
const BRIEF = "Build a calm task board that works on a phone.";
const HANDOFF = "Use the approved task-board brief.";

function pluginSource(agentId: string): string {
  return `import React, { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

const plannerAgentId = ${JSON.stringify(agentId)};

function PlanningPanel({ host, layout }) {
  const [stage, setStage] = useState("brief");
  const [brief, setBrief] = useState("");
  const [submitted, setSubmitted] = useState("");
  const Conversation = host.AgentConversation;

  if (stage === "brief") {
    return <View>
      <Text>Plan Factory</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Open planner" onPress={() => host.openAgent(plannerAgentId, { pin: true })}><Text>Open planner</Text></Pressable>
      <Text>{layout.compact ? "Compact planner" : "Wide planner"}</Text>
      <TextInput testID="planning-brief" accessibilityLabel="Project brief" value={brief} onChangeText={setBrief} />
      <Pressable accessibilityRole="button" accessibilityLabel="Continue" onPress={() => setStage("review")}><Text>Continue</Text></Pressable>
    </View>;
  }

  if (stage === "review") {
    return <View>
      <Text>Review plan</Text>
      <Text testID="planning-review-brief">{brief}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => setStage("brief")}><Text>Back</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Continue" onPress={() => setStage("handoff")}><Text>Continue</Text></Pressable>
    </View>;
  }

  if (!Conversation) return <Text>Embedded planning is unavailable.</Text>;
  return <View style={{ flex: 1 }}>
    <Text>Planner conversation</Text>
    <Text>{layout.compact ? "Compact planner" : "Wide planner"}</Text>
    <Text testID="planning-submitted">{submitted}</Text>
    <Conversation agentId={plannerAgentId} beforeSubmit={async ({ text }) => setSubmitted(text)} />
  </View>;
}

export default function contribute(plugin) {
  plugin.addWorkspacePanel({ id: "planning", title: "Plan Factory", icon: "ClipboardList", context: "workspace", Component: PlanningPanel });
  plugin.addCommandCenterItem({ id: "planning", title: "Plan Factory", icon: "ClipboardList", context: "workspace", onSelect({ openPanel }) { openPanel("planning"); } });
  return () => {};
}`;
}

async function openPlanningPanel(page: Page): Promise<void> {
  if (await page.getByTestId("planning-brief").isVisible()) return;
  const compact = (page.viewportSize()?.width ?? 1280) < 768;
  await page
    .getByTestId("workspace-tabs-row")
    .filter({ visible: true })
    .waitFor({ timeout: 30000 });
  if (compact) {
    await page.getByRole("button", { name: /^(Expand sidebar|Open menu)$/ }).click();
    await page.getByTestId("sidebar-command-center-search").click();
  } else {
    await page.keyboard.press("ControlOrMeta+k");
  }
  const commandCenter = page.getByTestId("command-center-panel");
  await expect(commandCenter).toBeVisible({ timeout: 30000 });
  await commandCenter.getByTestId("command-center-input").fill("Plan Factory");
  await commandCenter.getByRole("button", { name: "Plan Factory", exact: true }).click();
  await expect(commandCenter).not.toBeVisible();
  if (compact) await closeMobileAgentSidebar(page);
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const screenshot = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: screenshot });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
}

test.describe("plugin agent conversation", () => {
  test.describe.configure({ timeout: 180_000 });

  test("keeps a reviewed brief while routing into the host-owned planner conversation", async ({
    page,
  }, testInfo) => {
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-plugin-agent-conversation-e2e-"));
    const daemon = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await daemon.getDaemonConfig();
    const workspace = await seedWorkspace({ repoPrefix: "plugin-agent-conversation-" });

    try {
      const planner = await workspace.client.createAgent({
        provider: "mock",
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        title: "Factory planner",
        model: "ten-second-stream",
        modeId: "load-test",
      });
      await writeFile(
        path.join(directory, "openkals-plugin.json"),
        JSON.stringify({ id: PLUGIN_ID }),
      );
      await writeFile(path.join(directory, "index.tsx"), pluginSource(planner.id));
      await daemon.patchDaemonConfig({ pluginsEnabled: true });
      await daemon.installDirectoryPlugin(directory);

      await page.setViewportSize(WIDE_VIEWPORT);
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
      await openPlanningPanel(page);

      await test.step("the wide plan and review preserve the edited brief", async () => {
        await expect(page.getByText("Wide planner", { exact: true })).toBeVisible();
        await page.getByTestId("planning-brief").fill(BRIEF);
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await expect(page.getByText("Review plan", { exact: true })).toBeVisible();
        await expect(page.getByTestId("planning-review-brief")).toHaveText(BRIEF);
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await expect(page.getByTestId("planning-brief")).toHaveValue(BRIEF);
        await capture(page, testInfo, "planner-review-wide");
      });

      await test.step("Continue renders the actual host conversation and gates its send", async () => {
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await expect(page.getByText("Planner conversation", { exact: true })).toBeVisible();
        const composer = page.getByTestId("message-input-root").filter({ visible: true });
        await expect(composer).toBeVisible();
        await composer.locator("textarea[data-composer-input]").fill(HANDOFF);
        await composer.getByRole("button", { name: "Send message" }).click();
        await expect(page.getByTestId("planning-submitted")).toHaveText(HANDOFF);
      });

      await test.step("the same host panel adapts at the compact breakpoint", async () => {
        await page.setViewportSize(COMPACT_VIEWPORT);
        await expect(page.getByText("Planner conversation", { exact: true })).toBeVisible();
        await expect(page.getByText("Compact planner", { exact: true })).toBeVisible();
        await expect(page.getByTestId("planning-submitted")).toHaveText(HANDOFF);
        await capture(page, testInfo, "planner-conversation-compact");
      });
    } finally {
      await daemon.removePlugin(PLUGIN_ID).catch(() => undefined);
      await daemon
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await daemon.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  });
  test("opens a planner in another workspace on the same folder and keeps a route back", async ({
    page,
  }, testInfo) => {
    test.setTimeout(90000);
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-planner-workspace-e2e-"));
    const daemon = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await daemon.getDaemonConfig();
    const workspace = await seedWorkspace({ repoPrefix: "planner-workspace-" });
    try {
      const second = await workspace.client.createWorkspace({
        source: { kind: "directory", path: workspace.repoPath },
        title: "Planner workspace",
      });
      expect(second.error).toBeNull();
      expect(second.workspace?.id).not.toBe(workspace.workspaceId);
      const plannerWorkspaceId = second.workspace!.id;
      const origin = await workspace.client.createAgent({
        provider: "mock",
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        title: "Factory source",
        model: "ten-second-stream",
        modeId: "load-test",
      });
      const planner = await workspace.client.createAgent({
        provider: "mock",
        cwd: workspace.repoPath,
        workspaceId: plannerWorkspaceId,
        title: "Factory planner",
        model: "ten-second-stream",
        modeId: "load-test",
      });
      await writeFile(
        path.join(directory, "openkals-plugin.json"),
        JSON.stringify({ id: PLUGIN_ID }),
      );
      await writeFile(path.join(directory, "index.tsx"), pluginSource(planner.id));
      await daemon.patchDaemonConfig({ pluginsEnabled: true });
      await daemon.installDirectoryPlugin(directory);
      await gotoAppShell(page);
      for (const viewport of [WIDE_VIEWPORT, COMPACT_VIEWPORT]) {
        await page.setViewportSize(viewport);
        await page.goto(
          `/h/${encodeURIComponent(getServerId())}/workspace/${encodeURIComponent(workspace.workspaceId)}`,
        );
        await openPlanningPanel(page);
        await page.getByRole("button", { name: "Open planner", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/workspace/${plannerWorkspaceId}(?:[/?]|$)`));
        await expect(
          page.getByTestId("message-input-root").filter({ visible: true }),
        ).toBeVisible();
        await capture(page, testInfo, `planner-owned-workspace-${viewport.width}`);
        await page
          .getByRole("button", { name: /^(Expand sidebar|Open menu)$/ })
          .click({ timeout: 10000 });
        const otherProjects = page.getByTestId("sidebar-other-projects-toggle");
        if (
          (await otherProjects.isVisible()) &&
          (await otherProjects.getAttribute("aria-expanded")) !== "true"
        )
          await otherProjects.click();
        const projectRow = page.getByTestId(`sidebar-project-row-${workspace.projectKey}`);
        await expect(projectRow).toBeVisible();
        const chats = page.locator('[data-testid^="sidebar-project-chats-toggle-"]').first();
        if (!(await chats.isVisible())) await projectRow.click();
        await expect(chats).toBeVisible();
        if ((await chats.getAttribute("aria-expanded")) !== "true") await chats.click();
        await page.getByTestId(`sidebar-project-chat-${getServerId()}-${origin.id}`).click();
        await expect(page).toHaveURL(new RegExp(`/workspace/${workspace.workspaceId}(?:[/?]|$)`));
        await openPlanningPanel(page);
        await expect(page.getByTestId("planning-brief")).toBeVisible();
      }
    } catch (error) {
      await capture(page, testInfo, "planner-workspace-failure-before-cleanup");
      throw error;
    } finally {
      await daemon.removePlugin(PLUGIN_ID).catch(() => undefined);
      await daemon
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await daemon.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  });
});
