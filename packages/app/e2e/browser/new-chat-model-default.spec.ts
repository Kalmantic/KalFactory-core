import { expect, test } from "../support/fixtures";
import { clickNewChat } from "../support/helpers/launcher";
import { composerLocator } from "../support/helpers/composer";
import { connectSeedClient } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";

const BUILTIN_PROVIDER_IDS = [
  "claude",
  "codex",
  "copilot",
  "opencode",
  "pi",
  "omp",
  "agy",
  "open-models",
];

test.beforeEach(async () => {
  const client = await connectNewWorkspaceDaemonClient();
  try {
    await client.patchDaemonConfig({
      providers: Object.fromEntries(BUILTIN_PROVIDER_IDS.map((id) => [id, { enabled: false }])),
    });
  } finally {
    await client.close();
  }
});

test("new workspace displays the automatic unpriced provider and model", async ({
  page,
  withWorkspace,
}) => {
  await withWorkspace({ prefix: "new-workspace-model-automatic-" });
  await page.addInitScript(() => localStorage.removeItem("@openkals:new-chat-model-default"));
  await page.goto("/new");
  await expect(page.getByTestId("new-workspace-project-picker-trigger")).toBeVisible({
    timeout: 30_000,
  });
  const selector = page.getByTestId("combined-model-selector").filter({ visible: true }).first();
  await expect(selector).toContainText("Mock Load Test", { timeout: 30_000 });
  await expect(selector).toContainText("Five minute stream");
  await page.setViewportSize({ width: 390, height: 844 });
  const compactSelector = page
    .getByTestId("combined-model-selector")
    .filter({ visible: true })
    .first();
  await expect(compactSelector).toContainText("Mock Load Test");
  await expect(compactSelector).toContainText("Five minute stream");
  const submit = page.getByTestId("workspace-create-submit").filter({ visible: true }).first();
  await expect(submit).toBeVisible();
  let previousGeometry = "";
  await expect
    .poll(async () => {
      const [selectorBox, submitBox] = await Promise.all([
        compactSelector.boundingBox(),
        submit.boundingBox(),
      ]);
      if (!selectorBox || !submitBox) {
        previousGeometry = "";
        return false;
      }
      const geometry = JSON.stringify([selectorBox, submitBox]);
      const settled = geometry === previousGeometry;
      previousGeometry = geometry;
      const separate =
        selectorBox.x + selectorBox.width <= submitBox.x ||
        submitBox.x + submitBox.width <= selectorBox.x ||
        selectorBox.y + selectorBox.height <= submitBox.y ||
        submitBox.y + submitBox.height <= selectorBox.y;
      return settled && separate;
    })
    .toBe(true);
  await compactSelector.click();
  await expect(page.getByTestId("agent-controls-model-sheet")).toBeVisible();
});

test("a cold new chat selects and starts the available unpriced provider", async ({
  page,
  withWorkspace,
}) => {
  const workspace = await withWorkspace({ prefix: "new-chat-model-automatic-" });
  await page.addInitScript(() => localStorage.removeItem("@openkals:new-chat-model-default"));
  await page.goto(buildHostWorkspaceRoute(getServerId(), workspace.workspaceId));
  await clickNewChat(page);
  const input = composerLocator(page);
  await expect(input).toBeEditable({ timeout: 30_000 });
  const selector = page.getByTestId("combined-model-selector").filter({ visible: true }).first();
  await expect(selector).toContainText("Mock Load Test", { timeout: 30_000 });
  await expect(selector).toContainText("Five minute stream");
  await input.fill("Use the automatic model.");
  await input.press("Enter");
  const client = await connectSeedClient();
  try {
    await expect
      .poll(
        async () => {
          const result = await client.fetchAgents();
          return result.entries.map(({ agent }) => ({
            provider: agent.provider,
            model: agent.model,
            workspaceId: agent.workspaceId,
          }));
        },
        { timeout: 30_000 },
      )
      .toContainEqual({
        provider: "mock",
        model: "five-minute-stream",
        workspaceId: workspace.workspaceId,
      });
  } finally {
    await client.close();
  }
});

test("a cold new chat submits the explicitly saved model", async ({ page, withWorkspace }) => {
  const workspace = await withWorkspace({ prefix: "new-chat-model-default-" });
  await page.addInitScript(() => {
    localStorage.setItem(
      "@openkals:new-chat-model-default",
      JSON.stringify({ providerId: "mock", modelId: "one-minute-stream" }),
    );
  });
  await page.goto(buildHostWorkspaceRoute(getServerId(), workspace.workspaceId));
  await clickNewChat(page);
  const input = composerLocator(page);
  await expect(input).toBeEditable({ timeout: 30_000 });
  await expect(
    page.getByText("One minute stream", { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible({
    timeout: 30_000,
  });
  await input.fill("Use the configured model.");
  await input.press("Enter");
  const client = await connectSeedClient();
  try {
    await expect
      .poll(
        async () => {
          const result = await client.fetchAgents();
          return result.entries.map(({ agent }) => ({
            provider: agent.provider,
            model: agent.model,
            workspaceId: agent.workspaceId,
          }));
        },
        { timeout: 30_000 },
      )
      .toContainEqual({
        provider: "mock",
        model: "one-minute-stream",
        workspaceId: workspace.workspaceId,
      });
  } finally {
    await client.close();
  }
});

test("General settings saves an explicit model and restores Automatic", async ({
  page,
  withWorkspace,
}) => {
  const workspace = await withWorkspace({ prefix: "new-chat-setting-" });
  await page.addInitScript(() => localStorage.removeItem("@openkals:new-chat-model-default"));
  await page.goto(buildHostWorkspaceRoute(getServerId(), workspace.workspaceId));
  await page.getByTestId("sidebar-settings").filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/settings\/general$/);
  const setting = page.getByTestId("settings-new-chat-model");
  await expect(setting).toBeVisible();
  await setting.getByTestId("combined-model-selector").click();
  await page.getByTestId("model-provider-mock").click();
  await page.getByTestId("model-row-mock-one-minute-stream").click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("@openkals:new-chat-model-default")))
    .toBe(JSON.stringify({ providerId: "mock", modelId: "one-minute-stream" }));
  await setting.getByRole("button", { name: "Automatic" }).click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("@openkals:new-chat-model-default")))
    .toBeNull();
});
