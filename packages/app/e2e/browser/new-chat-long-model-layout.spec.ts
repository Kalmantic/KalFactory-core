import { expect, test } from "../support/fixtures";
import { seedModelProvider } from "../support/helpers/agent-profiles";
import { pairedFactoryPluginRoot } from "../support/helpers/factory-local";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { getServerId } from "../support/helpers/server-id";
import type { Page } from "@playwright/test";

async function expectAccessChoicesFit(page: Page) {
  const notice = page.getByTestId("factory-access-notice");
  await expect(notice).toBeVisible();
  const noticeBox = await notice.boundingBox();
  if (!noticeBox) throw new Error("Missing access notice");
  for (const choice of ["keep", "scope"]) {
    const box = await page.getByTestId(`factory-access-notice-${choice}`).boundingBox();
    if (!box) throw new Error("Missing access choice");
    expect(box.x).toBeGreaterThanOrEqual(noticeBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(noticeBox.x + noticeBox.width + 0.5);
    expect(box.y + box.height).toBeLessThanOrEqual(noticeBox.y + noticeBox.height + 0.5);
  }
}

test("long model names keep the new-chat controls beside Send", async ({
  page,
  e2eWorkerClient,
}, testInfo) => {
  test.setTimeout(180_000);
  const provider = await seedModelProvider({
    id: "layout-catalog",
    label: "Pi",
    models: [
      {
        id: "long-model",
        label: "MiniMax-M3.1-Flash with a longer configured model name",
        description: "Static catalog fixture; never dispatched",
      },
    ],
  });
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const wasEnabled = (await client.getDaemonConfig()).config.pluginsEnabled ?? false;
  const before = (await e2eWorkerClient.fetchAgents()).entries.map(({ agent }) => agent.id);
  const samples = [];
  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(pairedFactoryPluginRoot());
    await page.addInitScript(() => {
      localStorage.setItem(
        "@openkals:new-chat-model-default",
        JSON.stringify({ providerId: "layout-catalog", modelId: "long-model" }),
      );
    });
    for (const fontSize of [14, 21]) {
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/new?serverId=${encodeURIComponent(getServerId())}`);
        await page.evaluate(
          (size) =>
            localStorage.setItem(
              "@openkals:app-settings",
              JSON.stringify({ theme: "light", uiBaseFontSize: size }),
            ),
          fontSize,
        );
        await page.reload();
        await expect(page.getByTestId("run-mode-agent")).toBeVisible();
        const model = page.getByTestId("combined-model-selector");
        const send = page.getByTestId("workspace-create-submit");
        await expect(model).toHaveAttribute("aria-label", /MiniMax-M3.1-Flash/);
        await expect(send).toBeVisible();
        await expectAccessChoicesFit(page);
        const modelBox = await model.boundingBox();
        const sendBox = await send.boundingBox();
        expect(modelBox).not.toBeNull();
        expect(sendBox).not.toBeNull();
        if (!modelBox || !sendBox) throw new Error("Missing composer controls");
        samples.push({ width, fontSize, modelBox, sendBox });
        await page.screenshot({ path: testInfo.outputPath(`composer-${width}-${fontSize}.png`) });
        expect(
          modelBox.x + modelBox.width,
          `model overlaps Send at ${width}px, ${fontSize}px text`,
        ).toBeLessThanOrEqual(sendBox.x + 0.5);
        expect(modelBox.width).toBeGreaterThan(28);
        const labelBox = await model
          .getByText("MiniMax-M3.1-Flash with a longer configured model name", { exact: true })
          .boundingBox();
        expect(labelBox?.width, "selected model must retain readable space").toBeGreaterThanOrEqual(
          28,
        );
        for (const mode of ["agent", "factory", "pr"])
          await expect(page.getByTestId(`run-mode-${mode}`)).toBeVisible();
        await model.click();
        if (width < 768) {
          await expect(page.getByTestId("agent-controls-model")).toHaveAttribute(
            "aria-label",
            /MiniMax-M3.1-Flash/,
          );
          await expect(page.getByTestId("agent-controls-thinking")).toContainText("High");
        } else await expect(page.getByTestId("combobox-desktop-container")).toBeVisible();
        await page.keyboard.press("Escape");
      }
    }
    expect((await e2eWorkerClient.fetchAgents()).entries.map(({ agent }) => agent.id)).toEqual(
      before,
    );
  } finally {
    await testInfo.attach("composer-geometry", {
      body: JSON.stringify(samples, null, 2),
      contentType: "application/json",
    });
    await client.removePlugin("software-factory").catch(() => undefined);
    await client.patchDaemonConfig({ pluginsEnabled: wasEnabled });
    await client.close();
    await provider.restore();
  }
});
