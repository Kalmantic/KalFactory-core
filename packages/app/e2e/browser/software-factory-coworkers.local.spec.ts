import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { DaemonClient } from "@openkals/client/internal/daemon-client";
import { test, expect } from "../support/fixtures";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { getServerId } from "../support/helpers/server-id";

const PLUGIN = "software-factory";
const source =
  process.env.OPENKALS_COWORKER_PLUGIN_SOURCE ??
  path.resolve(__dirname, "../../../../../Software-Factory-Plugins");
interface Library {
  revision: number;
  coworkers: Array<{
    id: string;
    name: string;
    instructions: string;
    checklist: Array<{ id: string }>;
    references: Array<{ assetId: string; kind: string }>;
  }>;
  assets: Array<{ id: string; originalName: string; filePath: string }>;
}

test("AI CoWorkers Settings persists real edits and original files across desktop/compact themes without starting agents", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const client = await connectDaemonClient<DaemonClient>({
    clientIdPrefix: "coworker-settings-proof",
  });
  const initial = await client.getDaemonConfig();
  const uploadRoot = await mkdtemp(path.join(tmpdir(), "coworker-settings-uploads-"));
  const beforeAgents = (await client.fetchAgents()).entries.map((entry) => entry.agent.id);
  const get = () =>
    client.invokePluginRpc(PLUGIN, "factory.coworkers.library.get", {}) as Promise<Library>;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(source);
    expect((await client.listPlugins()).find((plugin) => plugin.id === PLUGIN)).toMatchObject({
      status: "running",
    });
    await page.goto(`/settings/hosts/${encodeURIComponent(getServerId())}/factory`);
    await page.getByTestId("settings-ai-coworkers").click();
    await expect(page.getByText("coworkers-settings", { exact: true })).toHaveCount(0);
    const settings = page.getByTestId("coworker-settings");
    await expect(settings.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
      "Dan Shipper",
    );
    const original = (await get()).coworkers[0]!;
    await settings.getByRole("textbox", { name: /^Folder on / }).fill(uploadRoot);
    const name = "Research coworker with a long readable name for the selected host";
    await settings.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    await settings.getByRole("button", { name: "Edit", exact: true }).click();
    const frame = page.frameLocator('iframe[title="Formatted instructions"]');
    const editor = frame.getByRole("textbox", { name: "Instructions", exact: true });
    await expect(editor).not.toBeEmpty();
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await editor.fill("Inspect the evidence");
    await editor.press("ControlOrMeta+a");
    await frame.getByRole("button", { name: "Bold", exact: true }).click();
    await frame.getByRole("button", { name: "Italic", exact: true }).click();
    await frame.getByRole("button", { name: "Link", exact: true }).click();
    await frame
      .getByRole("textbox", { name: "Link address", exact: true })
      .fill("https://example.com/source");
    await frame.getByRole("button", { name: "Apply link", exact: true }).click();
    await expect(frame.locator('a[href="https://example.com/source"]')).toHaveText(
      "Inspect the evidence",
    );
    await frame.getByRole("button", { name: "Heading", exact: true }).click();
    await settings.getByRole("button", { name: "Move down", exact: true }).first().click();
    for (const [label, fileName, bytes] of [
      ["Attach reference", "research.txt", Buffer.from("Original research\r\n")],
      ["Attach template", "template.docx", Buffer.from([0x50, 0x4b, 0x03, 0x04, 255, 0, 128])],
    ] as const) {
      const selection = page.waitForEvent("filechooser");
      await settings.getByRole("button", { name: label, exact: true }).click();
      await (
        await selection
      ).setFiles({ name: fileName, mimeType: "application/octet-stream", buffer: bytes });
      await expect(settings.getByText(fileName, { exact: true })).toBeVisible();
    }
    await settings.getByRole("button", { name: "Save coworker", exact: true }).first().click();
    await expect(settings.getByText("Saved for future launches.", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Read", exact: true }).click();
    await page
      .context()
      .route("https://example.com/source", (route) =>
        route.fulfill({ status: 200, body: "Instruction source link opened." }),
      );
    const originalUrl = page.url();
    await expect(editor).toHaveAttribute("contenteditable", "false");
    const opened = page.context().waitForEvent("page", { timeout: 10_000 });
    await frame.locator('a[href="https://example.com/source"]').click();
    const popup = await opened;
    await expect(popup).toHaveURL("https://example.com/source");
    await popup.close();
    expect(page.url()).toBe(originalUrl);
    await expect(settings.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(name);
    const saved = await get();
    expect(saved.assets.every((asset) => asset.filePath.startsWith(`${uploadRoot}/`))).toBe(true);
    await writeFile(testInfo.outputPath("saved-library.json"), JSON.stringify(saved, null, 2));
    const coworker = saved.coworkers.find((entry) => entry.id === original.id)!;
    expect(coworker).toMatchObject({ name });
    expect(coworker.instructions).toMatch(/^## /);
    expect(coworker.instructions).toContain("**");
    expect(coworker.instructions).toContain("https://example.com/source");
    expect(coworker.checklist[0]!.id).toBe(original.checklist[1]!.id);
    expect(coworker.references.map((entry) => entry.kind)).toEqual(["reference", "template"]);
    for (const ref of coworker.references) {
      const file = (await client.invokePluginRpc(PLUGIN, "factory.coworkers.assets.read", {
        id: ref.assetId,
      })) as { ok: boolean; base64: string };
      expect(file.ok).toBe(true);
      expect(file.base64).toBe(
        ref.kind === "reference"
          ? Buffer.from("Original research\r\n").toString("base64")
          : Buffer.from([0x50, 0x4b, 0x03, 0x04, 255, 0, 128]).toString("base64"),
      );
    }
    // Reload the real plugin subprocess and app, rather than reading browser storage.
    await client.reloadPlugin(PLUGIN);
    for (const width of [1280, 390])
      for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((next) => {
          const key = "@openkals:app-settings";
          const previous = JSON.parse(localStorage.getItem(key) ?? "{}");
          localStorage.setItem(key, JSON.stringify({ ...previous, theme: next }));
        }, theme);
        await page.reload();
        await expect(settings.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
          name,
        );
        await expect(frame.locator("h2")).toHaveText("Inspect the evidence");
        await expect(frame.locator("h2 a")).toHaveAttribute("href", "https://example.com/source");
        expect(await settings.evaluate((root) => root.scrollWidth <= root.clientWidth + 1)).toBe(
          true,
        );
        if (width === 390) {
          const bounds = await settings.getByRole("heading", { name, exact: true }).boundingBox();
          expect(bounds!.width).toBeGreaterThan(300);
        }
        await page.screenshot({
          path: testInfo.outputPath(`settings-${width}-${theme}.png`),
          fullPage: true,
        });
      }
    const filename = settings.getByRole("textbox", { name: "Document 1 filename", exact: true });
    const savedFilename = await filename.inputValue();
    await filename.fill("../report.md");
    await settings.getByRole("button", { name: "Save coworker", exact: true }).first().click();
    await expect(settings.getByRole("alert").first()).toContainText("filename matching");
    await expect(filename).toHaveValue("../report.md");
    await filename.fill(savedFilename);
    await settings.getByRole("textbox", { name: "Name", exact: true }).fill("");
    await page.getByTestId("plugin-surface-close").click();
    const decision = page.getByTestId("coworker-unsaved");
    await expect(decision).toBeVisible();
    await decision.getByRole("button", { name: "Save", exact: true }).click();
    await expect(decision.getByRole("alert")).toBeVisible();
    await decision.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(settings.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("");
    expect((await get()).coworkers.find((entry) => entry.id === original.id)!.name).toBe(name);
    await page.getByTestId("plugin-surface-close").click();
    await decision.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(settings).not.toBeVisible();
    expect((await client.fetchAgents()).entries.map((entry) => entry.agent.id)).toEqual(
      beforeAgents,
    );
    expect(errors).toEqual([]);
  } catch (error) {
    await writeFile(
      testInfo.outputPath("before-cleanup-editor.html"),
      await page
        .frameLocator('iframe[title="Formatted instructions"]')
        .locator("body")
        .innerHTML()
        .catch(() => "Editor unavailable"),
    );
    await page.screenshot({
      path: testInfo.outputPath("before-cleanup-failure.png"),
      fullPage: true,
    });
    await writeFile(
      testInfo.outputPath("before-cleanup-body.txt"),
      await page.locator("body").innerText(),
    );
    throw error;
  } finally {
    await writeFile(
      testInfo.outputPath("plugin-runtime.json"),
      JSON.stringify(
        {
          source,
          plugins: await client.listPlugins(),
          logs: await client.getPluginLogs(PLUGIN),
          pageErrors: errors,
        },
        null,
        2,
      ),
    );
    await client.removePlugin(PLUGIN).catch(() => {});
    await client.patchDaemonConfig({ pluginsEnabled: initial.config.pluginsEnabled ?? false });
    await client.close();
    await rm(uploadRoot, { recursive: true, force: true });
  }
});
