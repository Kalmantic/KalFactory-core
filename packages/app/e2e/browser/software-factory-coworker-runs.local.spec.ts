import path from "node:path";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { DaemonClient } from "@openkals/client/internal/daemon-client";
import { test, expect } from "../support/fixtures";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { buildHostWorkspaceRoute } from "../../src/utils/host-routes";
import { getServerId } from "../support/helpers/server-id";

const source =
  process.env.OPENKALS_COWORKER_PLUGIN_SOURCE ??
  path.resolve(__dirname, "../../../../../Software-Factory-Plugins");
interface Configuration {
  id: string;
  name: string;
  instructions: string;
  checklist: { id: string; text: string; required: boolean }[];
}
interface Library {
  revision: number;
  coworkers: Configuration[];
}
interface Run {
  id: string;
  agentId: string | null;
  workspaceId: string | null;
  directory: string;
  status: string;
  snapshot: { configuration: Configuration };
  outputs: { id: string; filePath: string; state: string }[];
}

test("AI CoWorker launches one pinned conversation and retains drafts, evidence and real downloads across layouts", async ({
  page,
  context,
  withWorkspace,
}, testInfo) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(25_000);
  const client = await connectDaemonClient<DaemonClient>({
    clientIdPrefix: "coworker-run-ui-proof",
  });
  const initial = await client.getDaemonConfig();
  const root = await mkdtemp(path.join(tmpdir(), "coworker-run-ui-"));
  const beforeProjects = new Set(
    (await client.fetchWorkspaces()).entries.map((item) => item.projectId),
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  async function rpc<T>(method: string, input: unknown): Promise<T> {
    return client.invokePluginRpc(
      "software-factory",
      `factory.coworkers.${method}`,
      input,
    ) as Promise<T>;
  }
  try {
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(source);
    let library = await rpc<Library>("library.get", {});
    const name = "Research coworker with a long name for a real selected host";
    const saved = await rpc<{ ok: boolean; library: Library }>("library.save", {
      expectedRevision: library.revision,
      coworker: {
        ...library.coworkers[0],
        name,
        model: "mock/ten-second-stream",
        saveFolder: root,
        deliverables: [
          {
            id: "md",
            title: "Markdown report",
            filename: "report.md",
            format: "markdown",
            required: true,
          },
          {
            id: "word",
            title: "Word report",
            filename: "report.docx",
            format: "word",
            required: true,
          },
          { id: "pdf", title: "PDF report", filename: "report.pdf", format: "pdf", required: true },
        ],
      },
    });
    expect(saved.ok).toBe(true);
    library = saved.library;
    const origin = await withWorkspace();
    await page.goto(buildHostWorkspaceRoute(getServerId(), origin.workspaceId));
    await page.getByTestId("workspace-new-tab-menu-trigger").click();
    await page.getByTestId("workspace-new-tab-menu-coworker").click();
    const panel = page.getByTestId("coworker-panel").filter({ visible: true });
    await expect(
      panel.getByRole("heading", { name: "Choose an AI CoWorker", exact: true }),
    ).toBeVisible();
    await expect(
      panel.getByRole("textbox", { name: "What would you like done?", exact: true }),
    ).toHaveCount(0);
    await panel.getByRole("button", { name: `${name}, PM`, exact: true }).click();
    await expect(panel.getByRole("heading", { name, exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Start coworker", exact: true }).click();
    await expect(panel.getByRole("alert")).toContainText("Describe what you want done");
    const task =
      "Make a report from the retained inputs. This is a synthetic provider fixture; no live model is called.";
    await panel.getByRole("textbox", { name: "What would you like done?", exact: true }).fill(task);
    await panel.getByRole("button", { name: "Change coworker", exact: true }).click();
    await panel.getByRole("button", { name: "Back to task", exact: true }).click();
    await expect(
      panel.getByRole("textbox", { name: "What would you like done?", exact: true }),
    ).toHaveValue(task);
    await expect(
      panel.getByRole("radio", { name: "mock/ten-second-stream", exact: true }),
    ).toHaveAttribute("aria-checked", "true");
    const originalBytes = Buffer.from("Original reference from the launch chooser.\r\n");
    const picker = page.waitForEvent("filechooser");
    await panel.getByRole("button", { name: "Add references", exact: true }).click();
    await (
      await picker
    ).setFiles({ name: "reference.txt", mimeType: "text/plain", buffer: originalBytes });
    await expect(panel.getByText("reference.txt", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Start coworker", exact: true }).click();
    let run!: Run;
    await expect
      .poll(
        async () => {
          const history = await rpc<{ ok: boolean; runs: Run[] }>("runs.list", {
            workspaceId: origin.workspaceId,
          });
          run = history.runs[0]!;
          return Boolean(run?.agentId && run.workspaceId);
        },
        { timeout: 40_000 },
      )
      .toBe(true);
    expect(run.workspaceId).toBe(origin.workspaceId);
    await expect(panel.getByRole("heading", { name, exact: true })).toBeVisible();
    const composer = panel.locator("textarea[data-composer-input]");
    await expect(composer).toBeVisible({ timeout: 30_000 });
    await composer.fill("Keep this unsent direction through progress updates.");
    await expect
      .poll(async () => (await client.fetchAgent({ agentId: run.agentId! }))?.agent.status, {
        timeout: 30_000,
      })
      .toBe("idle");
    await composer.fill(
      "Follow-up direction in the same conversation: keep the original task and retained files.",
    );
    await composer.press("Enter");
    await expect
      .poll(async () => (await client.fetchAgent({ agentId: run.agentId! }))?.agent.status, {
        timeout: 20_000,
      })
      .toBe("running");
    await composer.fill("Keep this unsent direction through progress updates.");
    await panel.getByRole("button", { name: "Recheck", exact: true }).click();
    await expect(composer).toHaveValue("Keep this unsent direction through progress updates.");
    await expect
      .poll(async () => (await client.fetchAgent({ agentId: run.agentId! }))?.agent.status, {
        timeout: 30_000,
      })
      .toBe("idle");
    expect(
      (await client.fetchAgents()).entries.filter(
        (item) => item.agent.workspaceId === run.workspaceId,
      ),
    ).toHaveLength(1);
    const progress = {
      version: 1,
      status: "done",
      summary: "Fixture recorded progress; required documents are still missing.",
      steps: run.snapshot.configuration.checklist.map((step) => ({
        id: step.id,
        status: "done",
        note: "Fixture evidence",
      })),
    };
    await writeFile(path.join(run.directory, "progress.json"), JSON.stringify(progress));
    await panel.getByRole("button", { name: "Recheck", exact: true }).click();
    await expect(panel.getByTestId("coworker-run-status")).toContainText("Needs input");
    await expect(composer).toHaveValue("Keep this unsent direction through progress updates.");
    await expect(panel.getByText("Missing file", { exact: true })).toHaveCount(3);

    // Supply genuine files as fixtures. This exercises retrieval/verification, not model generation.
    const dependencies = createRequire(path.join(source, "package.json"));
    const { PDFDocument } = dependencies("pdf-lib"),
      { zipSync, strToU8 } = dependencies("fflate");
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("Coworker fixture report");
    const word = zipSync({
      "[Content_Types].xml": strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
      "_rels/.rels": strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
      "word/document.xml": strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Coworker fixture report</w:t></w:r></w:p></w:body></w:document>',
      ),
    });
    const files = [
      Buffer.from("# Coworker fixture report\n\n**Verified** original Markdown bytes.\n"),
      Buffer.from(word),
      Buffer.from(await pdf.save()),
    ];
    for (const [index, output] of run.outputs.entries())
      await writeFile(output.filePath, files[index]!);
    await panel.getByRole("button", { name: "Recheck", exact: true }).click();
    await expect(panel.getByTestId("coworker-run-status")).toContainText("Completed", {
      timeout: 20_000,
    });
    await expect(composer).toHaveValue("Keep this unsent direction through progress updates.");
    await panel.getByRole("button", { name: "Files", exact: true }).click();
    await expect(composer).toBeVisible();
    const documents = panel.getByTestId("coworker-run-deliverables");
    for (let index = 0; index < 3; index++) {
      const event = page.waitForEvent("download");
      await documents.getByRole("button", { name: "Download", exact: true }).nth(index).click();
      const download = await event;
      expect(await readFile((await download.path())!)).toEqual(files[index]);
      await download.saveAs(testInfo.outputPath(download.suggestedFilename()));
    }
    const originalDownloadEvent = page.waitForEvent("download");
    await documents.getByRole("button", { name: "Download", exact: true }).last().click();
    expect(await readFile((await (await originalDownloadEvent).path())!)).toEqual(originalBytes);
    await documents.getByRole("button", { name: "Open", exact: true }).first().click();
    await expect(page.getByText("Coworker fixture report", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    await documents.getByRole("button", { name: "Open", exact: true }).nth(1).click();
    await expect(
      page.getByText("Preview unavailable for this format. Download the original document."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    await documents.getByRole("button", { name: "Open", exact: true }).nth(2).click();
    await expect(page.locator('object[aria-label="report.pdf"]')).toHaveAttribute("data", /^blob:/);
    await page.screenshot({ path: testInfo.outputPath("pdf-preview.png") });
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    for (const width of [1280, 390])
      for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((next) => {
          const key = "@openkals:app-settings";
          localStorage.setItem(
            key,
            JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), theme: next }),
          );
        }, theme);
        await page.reload();
        await expect(panel.getByTestId("coworker-run-status")).toContainText("Completed");
        await expect(composer).toBeVisible();
        await expect(composer).toHaveValue("Keep this unsent direction through progress updates.");
        await expect(panel.getByTestId("coworker-run-checklist")).not.toBeVisible();
        await expect(panel.getByTestId("coworker-run-deliverables")).not.toBeVisible();
        await page.screenshot({ path: testInfo.outputPath(`run-${width}-${theme}.png`) });
        await panel.getByRole("button", { name: "Checklist", exact: true }).click();
        await expect(panel.getByTestId("coworker-run-checklist")).toBeVisible();
        await expect(composer).toBeVisible();
        await expect(composer).toHaveValue("Keep this unsent direction through progress updates.");
        await page.screenshot({ path: testInfo.outputPath(`checklist-${width}-${theme}.png`) });
        await panel.getByRole("button", { name: "Files", exact: true }).click();
        await expect(documents).toBeVisible();
        await expect(composer).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath(`files-${width}-${theme}.png`) });
        await panel.getByRole("button", { name: "Files", exact: true }).click();
        await expect(documents).not.toBeVisible();
        await expect(composer).toBeVisible();
        expect(
          await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
        ).toBe(true);
      }
    await page.setViewportSize({ width: 1280, height: 900 });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await panel.getByRole("button", { name: "Files", exact: true }).click();
    await documents.getByRole("button", { name: "Copy link", exact: true }).first().click();
    await expect(panel.getByText(/Document link copied/)).toBeVisible();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toContain(`/h/${getServerId()}/workspace/`);
    expect(link).not.toContain(root);
    const currentUrl = page.url();
    await page.goto(link);
    await expect(page.getByTestId("coworker-document-panel")).toBeVisible();
    await expect(
      page.getByTestId("coworker-document-panel").locator("textarea[data-composer-input]"),
    ).toHaveCount(0);
    await expect(page.getByText("report.md", { exact: true }).first()).toBeVisible();
    await page.goto(currentUrl);
    await page
      .getByRole("button", { name: `${name} · PM`, exact: true })
      .first()
      .click();
    await expect(panel.getByTestId("coworker-run-status")).toContainText("Completed");
    library = await rpc<Library>("library.get", {});
    const changed = await rpc<{ ok: boolean }>("library.save", {
      expectedRevision: library.revision,
      coworker: { ...saved.library.coworkers[0], name: "Future coworker name" },
    });
    expect(changed.ok).toBe(true);
    await page.reload();
    await expect(panel.getByRole("heading", { name, exact: true })).toBeVisible();
    const agent = (await client.fetchAgent({ agentId: run.agentId! }))!.agent;
    expect(agent.provider).toBe("mock");
    expect(agent.model).toBe("ten-second-stream");
    expect(agent.workspaceId).toBe(run.workspaceId);
    await page.setViewportSize({ width: 390, height: 900 });
    await panel.getByRole("button", { name: "New run", exact: true }).click();
    await expect(
      panel.getByRole("heading", { name: "Choose an AI CoWorker", exact: true }),
    ).toBeVisible();
    await panel.getByRole("button", { name: "Future coworker name, PM", exact: true }).click();
    await expect(
      panel.getByRole("textbox", { name: "What would you like done?", exact: true }),
    ).toHaveValue("");
    await panel
      .getByRole("textbox", { name: "What would you like done?", exact: true })
      .fill("Keep a partial report after stopping this synthetic run.");
    await page.screenshot({ path: testInfo.outputPath("launch-390-dark.png") });
    await panel.getByRole("button", { name: "Start coworker", exact: true }).click();
    let stopped!: Run;
    await expect
      .poll(
        async () => {
          const history = await rpc<{ ok: boolean; runs: Run[] }>("runs.list", {
            workspaceId: origin.workspaceId,
          });
          stopped = history.runs.find((item) => item.id !== run.id)!;
          return Boolean(stopped?.agentId && stopped.workspaceId);
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await expect(
      panel.getByRole("heading", { name: "Future coworker name", exact: true }),
    ).toBeVisible();
    await writeFile(stopped.outputs[0]!.filePath, "# Partial report retained after Stop\n");
    await panel.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(panel.getByTestId("coworker-run-status")).toContainText("Stopped");
    await page.reload();
    await expect(panel.getByTestId("coworker-run-status")).toContainText("Stopped");
    await panel.getByRole("button", { name: "Files", exact: true }).click();
    await expect(panel.locator("textarea[data-composer-input]")).toBeVisible();
    await expect(documents.getByText("Verified file", { exact: true })).toHaveCount(1);
    await expect(documents.getByText("Missing file", { exact: true })).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath("stopped-390-dark.png") });
    // Both runs belong to the original project. Pair their existing named panels,
    // preserving the first completed report and the second run's partial files.
    expect(stopped.workspaceId).toBe(origin.workspaceId);
    expect(run.workspaceId).toBe(origin.workspaceId);
    await page.setViewportSize({ width: 1280, height: 900 });
    await panel.getByRole("button", { name: "Pair", exact: true }).click();
    await page.getByTestId(`pair-picker-agent-${run.agentId}`).click();
    const completedPanel = page
      .getByTestId("coworker-panel")
      .filter({ has: page.getByRole("heading", { name, exact: true }) });
    const partialPanel = page
      .getByTestId("coworker-panel")
      .filter({ has: page.getByRole("heading", { name: "Future coworker name", exact: true }) });
    await expect(completedPanel).toBeVisible();
    await expect(partialPanel).toBeVisible();
    await expect(completedPanel.getByTestId("pair-strip")).toContainText("Future coworker name");
    await expect(partialPanel.getByTestId("pair-strip")).toContainText(name);
    await expect(completedPanel.getByTestId("coworker-run-status")).toContainText("Completed");
    await expect(partialPanel.getByTestId("coworker-run-status")).toContainText("Stopped");
    await expect(completedPanel.locator("textarea[data-composer-input]")).toHaveValue(
      "Keep this unsent direction through progress updates.",
    );
    await page.screenshot({ path: testInfo.outputPath("paired-coworkers-1280-dark.png") });
    await page.setViewportSize({ width: 390, height: 900 });
    const activeCoworker = page.getByTestId("coworker-panel").filter({ visible: true });
    await expect(activeCoworker.locator("textarea[data-composer-input]")).toBeVisible();
    const activeName = await activeCoworker.getByRole("heading").first().textContent();
    await activeCoworker.getByTestId("pair-strip-partner").click();
    await expect(activeName === name ? partialPanel : completedPanel).toBeVisible();
    await page
      .getByTestId("coworker-panel")
      .filter({ visible: true })
      .getByTestId("pair-strip-partner")
      .click();
    await expect(activeName === name ? completedPanel : partialPanel).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("paired-coworkers-390-dark.png") });

    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(completedPanel.getByTestId("pair-send-to")).toHaveCount(0);
    await completedPanel.getByTestId("pair-options").click();
    await completedPanel.getByTestId("pair-send-to-partner").click();
    await completedPanel
      .locator("textarea[data-composer-input]")
      .fill("Please review the retained partial report using our existing conversation.");
    await completedPanel.locator("textarea[data-composer-input]").press("Enter");
    await expect
      .poll(async () => (await client.fetchAgent({ agentId: stopped.agentId! }))?.agent.status)
      .toBe("running");
    await partialPanel.getByRole("button", { name: "Recheck", exact: true }).click();
    await expect(partialPanel.getByTestId("coworker-run-status")).toContainText("Working");
    expect((await client.fetchAgent({ agentId: run.agentId! }))?.agent.status).toBe("idle");
    await partialPanel.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(partialPanel.getByTestId("coworker-run-status")).toContainText("Stopped");
    await completedPanel.getByRole("button", { name: "Pair", exact: true }).click();
    await page.getByTestId("pair-picker-unpair").click();
    await completedPanel.getByRole("button", { name: "Pair", exact: true }).click();
    await expect(page.getByTestId("pair-picker-new")).toHaveText("A new coworker");
    await page.getByTestId("pair-picker-new").click();
    const chooserPanel = page
      .getByTestId("coworker-panel")
      .filter({ has: page.getByRole("heading", { name: "Choose an AI CoWorker", exact: true }) });
    await expect(
      chooserPanel.getByRole("button", { name: "Boris Cherny, Plan / trial", exact: true }),
    ).toBeVisible();
    await expect(chooserPanel.locator("textarea[data-composer-input]")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("pair-new-coworker-chooser.png") });
    expect(
      (await rpc<{ ok: boolean; run: Run }>("runs.get", { runId: stopped.id })).run.snapshot
        .configuration.name,
    ).toBe("Future coworker name");
    expect(errors).toEqual([]);
    await writeFile(
      testInfo.outputPath("receipt.json"),
      JSON.stringify(
        {
          syntheticProvider: true,
          liveModelCalls: 0,
          syntheticTurnsInOneConversation: 2,
          pairedCoworkers: true,
          pairedStoppedRunResumed: true,
          newCoworkerPickerVerified: true,
          outputsWrittenByFixture: true,
          exactDownloadedBytes: true,
          stoppedRunId: stopped.id,
          originalDownloadedBytes: true,
          run,
          errors,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    await page
      .screenshot({ path: testInfo.outputPath("before-cleanup.png") })
      .catch(() => undefined);
    await writeFile(
      testInfo.outputPath("before-cleanup.txt"),
      await page.locator("body").ariaSnapshot(),
    ).catch(() => undefined);
    throw error;
  } finally {
    for (const workspace of (await client.fetchWorkspaces()).entries)
      if (!beforeProjects.has(workspace.projectId))
        await client.removeProject(workspace.projectId).catch(() => undefined);
    await client.patchDaemonConfig({ pluginsEnabled: initial.config.pluginsEnabled });
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});
