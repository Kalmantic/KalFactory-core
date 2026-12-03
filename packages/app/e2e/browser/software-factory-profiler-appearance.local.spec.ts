import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";

const execFileAsync = promisify(execFile);
const SETTINGS_KEY = "@openkals:app-settings";
const CELLS = [
  { theme: "dark", os: "light", width: 1280 },
  { theme: "light", os: "dark", width: 1280 },
  { theme: "light", os: "dark", width: 320 },
  { theme: "dark", os: "light", width: 390 },
] as const;

// Real AIDA writer and real host frame/RPC; report data is entirely synthetic.
async function generatedSyntheticHtml(directory: string): Promise<string> {
  const profiler = path.resolve(process.cwd(), "../../..", "ProfilerPlugin");
  const library = path.join(profiler, "node_modules/aidascore/dist/index.js");
  const now = 1_800_000_000_000;
  const report = {
    schemaVersion: 1,
    mode: "light",
    scope: { kind: "project", path: "/synthetic/profiler-visual-fixture" },
    generatedAt: now,
    window: { from: now - 86_400_000, to: now },
    metrics: {
      sessions: 2,
      agents: { synthetic: 2 },
      projects: 1,
      totalDurationMs: 60000,
      medianSessionMs: 30000,
      userPrompts: 3,
      toolCalls: 6,
      toolErrors: 1,
      toolErrorRate: 1 / 6,
      denials: 0,
      interrupts: 0,
      apiErrors: 0,
      turnsPerIntervention: 2,
      automationIndex: 40,
      tokens: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, cacheHitRate: null },
      topTools: [{ tool: "Synthetic tool", count: 6 }],
      hourHistogram: Array(24).fill(0),
    },
    repo: null,
    findings: [],
    artifacts: [],
    strengths: [],
    style: [{ label: "Synthetic trait", stat: "fixture", detail: "QA presentation only." }],
    funFacts: [],
    readiness: { score: 50, checks: [{ label: "Synthetic check", pass: false, note: "QA only." }] },
    ownership: { delegated: [], retained: [] },
    modelStats: {
      models: [
        {
          model: "Synthetic model",
          vendor: "QA",
          sessions: 2,
          tokensIn: 100,
          tokensOut: 20,
          cacheRead: 0,
          share: 1,
        },
      ],
      totalTokens: 120,
      overTime: {
        keys: ["Synthetic model"],
        buckets: [{ at: now, values: { "Synthetic model": 120 } }],
      },
      toolsOverTime: {
        keys: ["Synthetic tool"],
        buckets: [{ at: now, values: { "Synthetic tool": 6 } }],
      },
    },
    tier: null,
    badges: [],
    archetype: {
      name: "Synthetic QA example",
      tagline: "Not measured from private histories.",
      evidence: ["Generated test fixture"],
      art: "",
    },
    failureModes: [],
    goal: null,
    curriculum: [],
    guidance: null,
    warnings: ["SYNTHETIC QA DATA — no private histories or real agent metrics."],
  };
  const data = path.join(directory, "synthetic-report.json");
  await writeFile(data, JSON.stringify(report));
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import fs from "node:fs"; import {pathToFileURL} from "node:url"; const {HtmlReportWriter}=await import(pathToFileURL(process.argv[1]).href); process.stdout.write(new HtmlReportWriter("app").render(JSON.parse(fs.readFileSync(process.argv[2],"utf8"))));',
      library,
      data,
    ],
    { maxBuffer: 2 * 1024 * 1024 },
  );
  return stdout.replace(
    '<div class="wrap">',
    '<div class="wrap"><p role="note">SYNTHETIC QA DATA — appearance fixture only</p>',
  );
}

test("Profiler embedded report follows App appearance without altering report data or sandbox", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const originalConfig = await client.getDaemonConfig();
  const directory = testInfo.outputPath("synthetic-profiler");
  await mkdir(directory, { recursive: true });
  const html = await generatedSyntheticHtml(directory);
  const sourceHash = createHash("sha256").update(html).digest("hex");
  await writeFile(path.join(directory, "report.html"), html);
  await writeFile(path.join(directory, "openkals-plugin.json"), JSON.stringify({ id: "profiler" }));
  await writeFile(
    path.join(directory, "index.ts"),
    `import {defineRpc} from "@openkals/plugin/server";
import {z} from "zod";
const report=defineRpc({name:"profiler.report",input:z.object({cwd:z.string().optional()}),output:z.unknown()});
export default function contribute(plugin){plugin.handle(report,()=>(${JSON.stringify({ generatedAt: 1_800_000_000_000, sessions: 2, goal: null, findings: [], warnings: ["Synthetic QA data only"], html })}));return()=>{};}`,
  );
  const errors: string[] = [];
  const observations: Array<Record<string, unknown>> = [];
  const screenshots: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    expect(Number(process.env.E2E_DAEMON_PORT)).toBeGreaterThan(0);
    expect(Number(process.env.E2E_DAEMON_PORT)).not.toBe(6767);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);
    await page.goto(buildSettingsHostSectionRoute(getServerId(), "profiler"));
    for (const cell of CELLS) {
      await page.setViewportSize({ width: cell.width, height: 900 });
      await page.emulateMedia({ colorScheme: cell.os });
      await page.evaluate(
        ({ key, theme }) => {
          const current = JSON.parse(localStorage.getItem(key) ?? "{}");
          localStorage.setItem(
            key,
            JSON.stringify({ ...current, theme, uiFontFamily: "", monoFontFamily: "" }),
          );
        },
        { key: SETTINGS_KEY, theme: cell.theme },
      );
      await page.reload();
      await expect(page.getByTestId("settings-profiler-run")).toBeEnabled();
      await page.getByTestId("settings-profiler-scope-repo").click();
      await expect(page.getByTestId("settings-profiler-run")).toBeDisabled();
      await page.getByTestId("settings-profiler-scope-all").click();
      await page.getByTestId("settings-profiler-run").click();
      const iframe = page.locator('iframe[title="Profiler report"]');
      await expect(iframe).toHaveAttribute("sandbox", "");
      const frame = page.frameLocator('iframe[title="Profiler report"]');
      await expect(frame.getByRole("note")).toContainText("SYNTHETIC QA DATA");
      await expect(frame.locator("script")).toHaveCount(0);
      await expect(frame.locator(`#t-${cell.theme}`)).toBeChecked();
      await expect(frame.locator(".themer")).toBeHidden();
      expect(
        await frame
          .locator("input.t")
          .evaluateAll((inputs) =>
            inputs.every(
              (input) =>
                getComputedStyle(input).display === "none" ||
                input.getAttribute("tabindex") === "-1",
            ),
          ),
      ).toBe(true);
      const sample = await frame.locator("body").evaluate((body) => {
        const style = getComputedStyle(body);
        let parentAccess = "allowed";
        try {
          void window.parent.document.body;
        } catch (error) {
          parentAccess = error instanceof Error ? error.name : "denied";
        }
        return {
          background: style.backgroundColor,
          foreground: style.color,
          font: style.fontFamily,
          size: style.fontSize,
          series1: style.getPropertyValue("--s1").trim(),
          critical: style.getPropertyValue("--critical").trim(),
          viewport: window.innerWidth,
          documentWidth: Math.max(document.documentElement.scrollWidth, body.scrollWidth),
          parentAccess,
        };
      });
      expect(sample.font).toBe("system-ui, sans-serif");
      expect(sample.size).toBe("14px");
      expect(sample.background).toBe(
        cell.theme === "light" ? "rgb(250, 253, 247)" : "rgb(20, 18, 13)",
      );
      expect(sample.foreground).toBe(
        cell.theme === "light" ? "rgb(20, 18, 13)" : "rgb(250, 253, 247)",
      );
      expect(sample.series1).toBe(cell.theme === "light" ? "#2a78d6" : "#3987e5");
      expect(sample.critical).toBe(cell.theme === "light" ? "#dc4c4c" : "#ff8b98");
      expect(sample.parentAccess).toBe("SecurityError");
      expect(sample.documentWidth).toBeLessThanOrEqual(sample.viewport + 1);
      // A hidden but focusable report radio must expose focus on its visible label.
      await frame.locator("#p1").focus();
      await page.keyboard.press("ArrowRight");
      await expect(frame.locator("#p2")).toBeChecked();
      const focus = await frame.locator('nav label[for="p2"]').evaluate((element) => ({
        width: getComputedStyle(element).outlineWidth,
        style: getComputedStyle(element).outlineStyle,
      }));
      expect(focus).toEqual({ width: "2px", style: "solid" });
      await expect(frame.locator(".page2").last()).toBeVisible();
      await frame.locator('nav label[for="p7"]').click();
      await expect(frame.locator("#p7")).toBeChecked();
      await expect(frame.getByText("Synthetic check", { exact: true })).toBeVisible();
      const tabWidths: Array<{ tab: number; viewport: number; width: number }> = [];
      for (let tab = 1; tab <= 9; tab += 1) {
        await frame.locator(`nav label[for="p${tab}"]`).click();
        await expect(frame.locator(`#p${tab}`)).toBeChecked();
        await expect(frame.locator(`.page${tab}`).last()).toBeVisible();
        const widths = await frame.locator("body").evaluate((body) => ({
          viewport: window.innerWidth,
          width: Math.max(body.scrollWidth, document.documentElement.scrollWidth),
        }));
        expect(widths.width, `report page ${tab} must fit its own iframe`).toBeLessThanOrEqual(
          widths.viewport + 1,
        );
        tabWidths.push({ tab, ...widths });
      }
      await frame.locator('nav label[for="p1"]').click();
      await frame.locator("#p1").evaluate((element) => (element as HTMLElement).blur());
      await page
        .getByTestId("settings-profiler-run")
        .evaluate((element) => (element as HTMLElement).blur());
      const file = testInfo.outputPath(`profiler-${cell.theme}-${cell.width}.png`);
      await page.screenshot({ path: file, fullPage: true });
      screenshots.push(file);
      observations.push({ ...cell, sample, focus, tabWidths });
    }
    expect(observations[0].sample).not.toEqual(observations[1].sample);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate((key) => {
      const current = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(
        key,
        JSON.stringify({
          ...current,
          theme: "dark",
          uiFontFamily: "Arial, sans-serif",
          monoFontFamily: '"Courier New", monospace',
          uiBaseFontSize: 18,
        }),
      );
    }, SETTINGS_KEY);
    await page.reload();
    await page.getByTestId("settings-profiler-run").click();
    const frame = page.frameLocator('iframe[title="Profiler report"]');
    await expect(frame.getByRole("note")).toBeVisible();
    const custom = await frame.locator("body").evaluate((body) => ({
      family: getComputedStyle(body).fontFamily,
      size: getComputedStyle(body).fontSize,
      mono: getComputedStyle(body.querySelector(".sub")!).fontFamily,
    }));
    expect(custom).toEqual({
      family: "Arial, sans-serif",
      size: "18px",
      mono: '"Courier New", monospace',
    });
    // Backend payload and standalone writer remain intact, rather than rewriting metrics/CSS upstream.
    const payload = (await client.invokePluginRpc("profiler", "profiler.report", {})) as {
      html: string;
    };
    expect(createHash("sha256").update(payload.html).digest("hex")).toBe(sourceHash);
    expect(await readFile(path.join(directory, "report.html"), "utf8")).toBe(html);
    expect(html).toContain("--sans:Inter,");
    expect(html).toContain('id="t-auto" checked');
    expect(errors).toEqual([]);
    const receipt = {
      observations,
      custom,
      screenshots,
      errors,
      sourceHash,
      reportData: "synthetic",
      writer: "real AIDA HtmlReportWriter(app)",
      hostRpc: "actual isolated fixture plugin",
      providersExecuted: false,
      privateHistoriesRead: false,
      daemonPort: Number(process.env.E2E_DAEMON_PORT),
    };
    await writeFile(
      testInfo.outputPath("profiler-appearance-audit.json"),
      JSON.stringify(receipt, null, 2),
    );
    await testInfo.attach("profiler-appearance-audit.json", {
      body: Buffer.from(JSON.stringify(receipt)),
      contentType: "application/json",
    });
  } finally {
    await client.removePlugin("profiler").catch(() => undefined);
    await client
      .patchDaemonConfig({ pluginsEnabled: originalConfig.config.pluginsEnabled ?? false })
      .catch(() => undefined);
    await client.close().catch(() => undefined);
  }
});
