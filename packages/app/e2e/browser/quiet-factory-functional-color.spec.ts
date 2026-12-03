import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { buildHostWorkspaceRoute } from "../../src/utils/host-routes";
import {
  FUNCTIONAL_COLOR_BOUNDARIES,
  functionalColorBoundaryFor,
  type FunctionalColorSurface,
} from "../../src/styles/functional-color-boundaries";
import { test, expect } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import { connectSeedClient } from "../support/helpers/seed-client";
import { TerminalE2EHarness, withTerminalInApp } from "../support/helpers/terminal-dsl";
import { waitForTerminalContent } from "../support/helpers/terminal-perf";
import { createTempGitRepo } from "../support/helpers/workspace";
import { openChangesPanel, waitForWorkspaceTabsVisible } from "../support/helpers/workspace-tabs";

const ANSI_RED_SENTINEL = "ANSI_RED_SENTINEL";
const ANSI_GREEN_SENTINEL = "ANSI_GREEN_SENTINEL";
const FUNCTIONAL_COLOR_SOURCE_FILES = [
  "packages/app/e2e/browser/quiet-factory-functional-color.spec.ts",
  "packages/app/src/components/terminal-emulator.tsx",
  "packages/app/src/git/diff-document/palette.ts",
  "packages/app/src/git/diff-document/paint.web.ts",
  "packages/app/src/git/diff-pane.tsx",
  "packages/app/src/styles/theme.ts",
  "packages/app/src/styles/functional-color-boundaries.ts",
] as const;
// Keep the acceptance colors local to the browser harness. Importing the React Native theme
// module into Playwright's Node process crosses the runtime boundary before test discovery.
const QUIET_FACTORY_COLORS = {
  addition: "#3e704a",
  deletion: "#9d433b",
  darkAddition: "#6cb17b",
  darkDeletion: "#d8847b",
  darkSurface: "#14120D",
  lemon: "#F5C518",
  surface: "#FAFDF7",
  tangerine: "#FF5A1F",
} as const;

const DIFF_MODES = [
  {
    name: "light-wide",
    compact: false,
    theme: "light",
    viewport: { width: 1400, height: 900 },
    palette: {
      addition: QUIET_FACTORY_COLORS.addition,
      deletion: QUIET_FACTORY_COLORS.deletion,
      surface: QUIET_FACTORY_COLORS.surface,
    },
    neutralChrome: /rgb\((250, 253, 247|241, 244, 235)\)/,
  },
  {
    name: "dark-wide",
    compact: false,
    theme: "dark",
    viewport: { width: 1400, height: 900 },
    palette: {
      addition: QUIET_FACTORY_COLORS.darkAddition,
      deletion: QUIET_FACTORY_COLORS.darkDeletion,
      surface: QUIET_FACTORY_COLORS.darkSurface,
    },
    neutralChrome: /rgb\((20, 18, 13|42, 37, 25)\)/,
  },
  {
    name: "dark-compact",
    compact: true,
    theme: "dark",
    viewport: { width: 390, height: 844 },
    palette: {
      addition: QUIET_FACTORY_COLORS.darkAddition,
      deletion: QUIET_FACTORY_COLORS.darkDeletion,
      surface: QUIET_FACTORY_COLORS.darkSurface,
    },
    neutralChrome: /rgb\((20, 18, 13|42, 37, 25)\)/,
  },
] as const;

const TERMINAL_MODES = [
  {
    name: "light-wide",
    theme: "light",
    viewport: { width: 1400, height: 900 },
    neutralChrome: /rgb\((250, 253, 247|241, 244, 235)\)/,
  },
  {
    name: "dark-compact",
    theme: "dark",
    viewport: { width: 390, height: 844 },
    neutralChrome: /rgb\((20, 18, 13|42, 37, 25)\)/,
  },
] as const;

interface TerminalCellColors {
  red: number[];
  green: number[];
}

interface TerminalDropPaint {
  background: string;
  borderColors: string[];
  borderWidths: string[];
  fill: string;
  opacity: string;
}

interface FunctionalColorCompletionManifest {
  requirement: "TC-113" | "TC-114";
  completed: boolean;
  failure: string | null;
  hostRevision: string;
  sourceSha256: Record<string, string>;
  boundary: {
    daemonPort: number;
    daemonHome: string;
    viewport: { width: number; height: number } | null;
    resolvedTheme: {
      saved: string | null;
      systemDark: boolean;
      hostChromeBackground: string;
    } | null;
    projectId: string | null;
    workspaceId: string | null;
    terminalId: string | null;
    fixturePath: string | null;
  };
  observations: Record<string, unknown> | null;
  screenshot: { path: string; sha256: string } | null;
  cleanup: {
    terminalKilled: boolean | null;
    terminalAbsentFromFreshClient: boolean | null;
    projectRemoved: boolean;
    projectAbsentFromFreshClient: boolean;
    workspaceAbsentFromFreshClient: boolean;
    fixtureDirectoryRemoved: boolean;
    daemonLog: { path: string; sha256: string } | null;
    errors: string[];
  };
}

async function fileSha256(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
}

async function absentOnDisk(location: string): Promise<boolean> {
  try {
    await stat(location);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

async function makeCompletionManifest(
  requirement: FunctionalColorCompletionManifest["requirement"],
): Promise<FunctionalColorCompletionManifest> {
  const root = path.resolve(__dirname, "../../../..");
  return {
    requirement,
    completed: false,
    failure: null,
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        FUNCTIONAL_COLOR_SOURCE_FILES.map(async (file) => [
          file,
          await fileSha256(path.join(root, file)),
        ]),
      ),
    ),
    boundary: {
      daemonPort: Number(getE2EDaemonPort()),
      daemonHome: process.env.E2E_OPENKALS_HOME ?? "",
      viewport: null,
      resolvedTheme: null,
      projectId: null,
      workspaceId: null,
      terminalId: null,
      fixturePath: null,
    },
    observations: null,
    screenshot: null,
    cleanup: {
      terminalKilled: requirement === "TC-113" ? false : null,
      terminalAbsentFromFreshClient: requirement === "TC-113" ? false : null,
      projectRemoved: false,
      projectAbsentFromFreshClient: false,
      workspaceAbsentFromFreshClient: false,
      fixtureDirectoryRemoved: false,
      daemonLog: null,
      errors: [],
    },
  };
}

async function captureCompletionScreenshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<{ path: string; sha256: string }> {
  const screenshot = testInfo.outputPath(`${name}.png`);
  const bytes = await page.screenshot({ path: screenshot });
  await testInfo.attach(name, { path: screenshot, contentType: "image/png" });
  return { path: screenshot, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function readResolvedTheme(page: Page) {
  const preference = await page.evaluate(() => {
    const raw = localStorage.getItem("@openkals:app-settings");
    const saved = raw ? ((JSON.parse(raw) as { theme?: string }).theme ?? null) : null;
    return {
      saved,
      systemDark: matchMedia("(prefers-color-scheme: dark)").matches,
    };
  });
  return {
    ...preference,
    hostChromeBackground: await effectiveBackground(page, "workspace-tabs-row"),
  };
}

async function retainCompletionManifest(
  manifest: FunctionalColorCompletionManifest,
  testInfo: TestInfo,
): Promise<void> {
  const { daemonHome } = manifest.boundary;
  try {
    if (!daemonHome) throw new Error("Isolated E2E daemon home was not published");
    const logPath = testInfo.outputPath(
      `${manifest.requirement.toLowerCase()}-isolated-daemon.log`,
    );
    await copyFile(path.join(daemonHome, "daemon.log"), logPath);
    manifest.cleanup.daemonLog = { path: logPath, sha256: await fileSha256(logPath) };
    await testInfo.attach(`${manifest.requirement}-isolated-daemon-log`, {
      path: logPath,
      contentType: "text/plain",
    });
  } catch (error) {
    manifest.cleanup.errors.push(`retain daemon log: ${String(error)}`);
  }
  manifest.completed =
    manifest.failure === null &&
    manifest.observations !== null &&
    manifest.screenshot !== null &&
    manifest.cleanup.errors.length === 0 &&
    manifest.cleanup.terminalKilled !== false &&
    manifest.cleanup.terminalAbsentFromFreshClient !== false &&
    manifest.cleanup.projectRemoved &&
    manifest.cleanup.projectAbsentFromFreshClient &&
    manifest.cleanup.workspaceAbsentFromFreshClient &&
    manifest.cleanup.fixtureDirectoryRemoved &&
    manifest.cleanup.daemonLog !== null;
  const manifestPath = testInfo.outputPath(
    `${manifest.requirement.toLowerCase()}-functional-color-completion.json`,
  );
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await testInfo.attach(`${manifest.requirement}-functional-color-completion`, {
    path: manifestPath,
    contentType: "application/json",
  });
}

function cssRgba(color: string): [number, number, number, number] {
  const channels = color.match(/[\d.]+/g)?.map(Number);
  if (!channels || channels.length < 3 || channels.length > 4) {
    throw new Error(`Expected computed RGB color, received ${color}`);
  }
  return [channels[0]!, channels[1]!, channels[2]!, channels[3] ?? 1];
}

function paintedColor(color: string, background: string): [number, number, number] {
  const [red, green, blue, alpha] = cssRgba(color);
  const [baseRed, baseGreen, baseBlue] = cssRgba(background);
  return [
    red * alpha + baseRed * (1 - alpha),
    green * alpha + baseGreen * (1 - alpha),
    blue * alpha + baseBlue * (1 - alpha),
  ];
}

function contrastRatio(a: readonly number[], b: readonly number[]): number {
  const luminance = (channels: readonly number[]) => {
    const [red, green, blue] = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return red! * 0.2126 + green! * 0.7152 + blue! * 0.0722;
  };
  const high = Math.max(luminance(a), luminance(b));
  const low = Math.min(luminance(a), luminance(b));
  return (high + 0.05) / (low + 0.05);
}

async function startTerminalFileDrag(page: Page): Promise<void> {
  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="terminal-surface"]');
    if (!root) throw new Error("Terminal surface is unavailable for file drag");
    const dragWindow = window as Window & {
      __terminalDropProbe?: { transfer: DataTransfer; interval: number };
    };
    if (dragWindow.__terminalDropProbe) {
      clearInterval(dragWindow.__terminalDropProbe.interval);
    }
    const transfer = new DataTransfer();
    transfer.items.add(new File(["drop"], "terminal-drop.txt", { type: "text/plain" }));
    const dispatch = (type: "dragenter" | "dragover") => {
      const event = new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      });
      root.dispatchEvent(event);
      return event.defaultPrevented;
    };
    if (!dispatch("dragenter") || !dispatch("dragover")) {
      throw new Error("Terminal did not accept the browser Files drag");
    }
    dragWindow.__terminalDropProbe = {
      transfer,
      interval: window.setInterval(() => {
        dispatch("dragover");
      }, 50),
    };
  });
}

async function finishTerminalFileDrag(page: Page, type: "dragleave" | "drop"): Promise<void> {
  await page.evaluate((eventType) => {
    const root = document.querySelector<HTMLElement>('[data-testid="terminal-surface"]');
    const dragWindow = window as Window & {
      __terminalDropProbe?: { transfer: DataTransfer; interval: number };
    };
    const probe = dragWindow.__terminalDropProbe;
    if (!root || !probe) throw new Error("Terminal file drag is unavailable for cleanup");
    clearInterval(probe.interval);
    delete dragWindow.__terminalDropProbe;
    const event = new DragEvent(eventType, {
      bubbles: true,
      cancelable: true,
      dataTransfer: probe.transfer,
      relatedTarget: eventType === "dragleave" ? document.body : null,
    });
    root.dispatchEvent(event);
    if (!event.defaultPrevented) throw new Error(`Terminal did not accept ${eventType}`);
  }, type);
}

async function readTerminalDropPaint(page: Page): Promise<TerminalDropPaint> {
  return page.getByTestId("terminal-surface").evaluate((root) => {
    const overlay = root.lastElementChild;
    if (!overlay) throw new Error("Terminal drop overlay is unavailable");
    const rootStyle = getComputedStyle(root);
    const style = getComputedStyle(overlay);
    return {
      background: rootStyle.backgroundColor,
      borderColors: [
        style.borderTopColor,
        style.borderRightColor,
        style.borderBottomColor,
        style.borderLeftColor,
      ],
      borderWidths: [
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ],
      fill: style.backgroundColor,
      opacity: style.opacity,
    };
  });
}

async function setPersistedTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.evaluate((nextTheme) => {
    localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: nextTheme }));
  }, theme);
}

async function readTerminalPaletteIndexes(page: Page): Promise<{ red: number[]; green: number[] }> {
  const colors = await readTerminalSentinelColors(page);
  return {
    red: [...new Set(colors.red)],
    green: [...new Set(colors.green)],
  };
}

async function dispatchUnsupportedTerminalDrag(page: Page): Promise<boolean[]> {
  return page.getByTestId("terminal-surface").evaluate((root) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", "not a file");
    return ["dragenter", "dragover"].map((type) => {
      const event = new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      });
      root.dispatchEvent(event);
      return event.defaultPrevented;
    });
  });
}

async function attachFunctionalColorEvidence(
  testInfo: TestInfo,
  surface: FunctionalColorSurface,
  observations: Readonly<Record<string, unknown>>,
): Promise<void> {
  const artifact = testInfo.outputPath(`${surface}-functional-color-evidence.json`);
  await writeFile(
    artifact,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        approvedBoundaries: FUNCTIONAL_COLOR_BOUNDARIES,
        classification: functionalColorBoundaryFor(surface),
        observations,
      },
      null,
      2,
    )}\n`,
  );
  await testInfo.attach(`${surface}-functional-color-evidence`, {
    path: artifact,
    contentType: "application/json",
  });
}

function hasAnsiSentinels(text: string): boolean {
  return text.includes(ANSI_RED_SENTINEL) && text.includes(ANSI_GREEN_SENTINEL);
}

async function readTerminalSentinelColors(page: Page): Promise<TerminalCellColors> {
  return page.evaluate(
    ({ greenSentinel, redSentinel }) => {
      interface InspectableCell {
        getFgColor: () => number;
        isFgPalette: () => boolean;
      }

      interface InspectableLine {
        getCell: (column: number) => InspectableCell | undefined;
        translateToString: (trim: boolean) => string;
      }

      const terminal = (
        window as Window & {
          __openkalsTerminal?: {
            buffer: {
              active: {
                getLine: (row: number) => InspectableLine | undefined;
                length: number;
              };
            };
          };
        }
      ).__openkalsTerminal;
      if (!terminal) throw new Error("Mounted xterm instance is unavailable");

      const result: TerminalCellColors = { red: [], green: [] };
      const buffer = terminal.buffer.active;
      for (let row = 0; row < buffer.length; row += 1) {
        const line = buffer.getLine(row);
        if (!line) continue;
        const text = line.translateToString(false);
        for (const [sentinel, target] of [
          [redSentinel, result.red],
          [greenSentinel, result.green],
        ] as const) {
          const start = text.indexOf(sentinel);
          if (start < 0) continue;
          const cells: InspectableCell[] = [];
          for (let column = start; column < start + sentinel.length; column += 1) {
            const cell = line.getCell(column);
            if (cell) cells.push(cell);
          }
          // The real PTY echoes the command before printing its result. The command text uses the
          // default foreground; only the complete rendered result should satisfy this probe.
          if (cells.length === sentinel.length && cells.every((cell) => cell.isFgPalette())) {
            target.push(...cells.map((cell) => cell.getFgColor()));
          }
        }
      }
      return result;
    },
    { greenSentinel: ANSI_GREEN_SENTINEL, redSentinel: ANSI_RED_SENTINEL },
  );
}

async function readBrandFillsOutside(page: Page, excludedTestId: string): Promise<string[]> {
  return page.evaluate(
    ({ excludedId, lemon, tangerine }) => {
      const targetColors = new Set([lemon, tangerine].map(toRgb));
      return Array.from(document.querySelectorAll<HTMLElement>("body *"))
        .filter(
          (element) =>
            !element.closest(`[data-testid="${excludedId}"]`) ||
            Boolean(element.closest('[data-functional-color-owner="host-chrome"]')),
        )
        .filter((element) => {
          const bounds = element.getBoundingClientRect();
          return bounds.width >= 12 && bounds.height >= 12;
        })
        .map((element) => getComputedStyle(element).backgroundColor)
        .filter((color) => targetColors.has(color));

      function toRgb(hex: string): string {
        const value = Number.parseInt(hex.slice(1), 16);
        return `rgb(${value >> 16}, ${(value >> 8) & 255}, ${value & 255})`;
      }
    },
    {
      excludedId: excludedTestId,
      lemon: QUIET_FACTORY_COLORS.lemon,
      tangerine: QUIET_FACTORY_COLORS.tangerine,
    },
  );
}

async function effectiveBackground(page: Page, testId: string, within?: Locator): Promise<string> {
  return (within ?? page)
    .getByTestId(testId)
    .filter({ visible: true })
    .first()
    .evaluate((element) => {
      let current: Element | null = element;
      while (current) {
        const color = getComputedStyle(current).backgroundColor;
        if (color !== "transparent" && color !== "rgba(0, 0, 0, 0)") return color;
        current = current.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    });
}

async function assertTerminalHostOverlaySpendsColorBudget(
  page: Page,
  overlay: Locator,
): Promise<void> {
  const originalFill = await overlay.evaluate(
    (element) => (element as HTMLElement).style.backgroundColor,
  );
  try {
    await overlay.evaluate((element) => {
      (element as HTMLElement).style.backgroundColor = "#ff5a1f";
    });
    const injectedBudget = await auditQuietFactoryColorBudget(page);
    expect(
      injectedBudget.tangerine.filter((region) => region.testId === "terminal-file-drop-overlay"),
    ).toHaveLength(1);
  } finally {
    await overlay.evaluate((element, fill) => {
      (element as HTMLElement).style.backgroundColor = fill;
    }, originalFill);
  }
  const restoredBudget = await auditQuietFactoryColorBudget(page);
  expect(
    restoredBudget.tangerine.filter((region) => region.testId === "terminal-file-drop-overlay"),
  ).toEqual([]);
}

test.describe("Quiet Factory functional color containment", () => {
  test.describe.configure({ timeout: 90_000 });

  for (const mode of TERMINAL_MODES)
    test(`keeps real PTY ANSI colors inside neutral terminal chrome (${mode.name})`, async ({
      page,
    }, testInfo) => {
      const manifest = await makeCompletionManifest("TC-113");
      let harness: TerminalE2EHarness | null = null;
      let failure: unknown = null;
      try {
        expect(manifest.boundary.daemonPort).not.toBe(6767);
        if (!manifest.boundary.daemonHome) throw new Error("Isolated E2E daemon home is missing");
        await page.addInitScript((theme) => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme }));
        }, mode.theme);
        await page.setViewportSize({ width: 1400, height: 900 });
        harness = await TerminalE2EHarness.create({ tempPrefix: "quiet-ansi-" });
        manifest.boundary.projectId = harness.projectId;
        manifest.boundary.workspaceId = harness.workspaceId;
        manifest.boundary.fixturePath = harness.tempRepo.path;
        const created = await harness.createTerminal({ name: "ANSI colors" });
        manifest.boundary.terminalId = created.id;
        await harness.openTerminal(page, { terminalId: created.id });
        await page.setViewportSize(mode.viewport);
        await expect(page.getByTestId("terminal-surface")).toBeVisible();
        await expect(page.getByText("Workspace unavailable", { exact: true })).toBeHidden();
        manifest.boundary.viewport = page.viewportSize();
        manifest.boundary.resolvedTheme = await readResolvedTheme(page);
        expect(manifest.boundary.resolvedTheme.saved).toBe(mode.theme);
        expect(manifest.boundary.resolvedTheme.hostChromeBackground).toMatch(mode.neutralChrome);
        {
          await harness.setupPrompt(page);
          const terminal = harness.terminalSurface(page);
          await terminal.pressSequentially(
            `printf '\\033[31m${ANSI_RED_SENTINEL}\\033[0m \\033[32m${ANSI_GREEN_SENTINEL}\\033[0m\\n'\n`,
            { delay: 0 },
          );
          await waitForTerminalContent(page, hasAnsiSentinels, 10_000);
          // The real PTY echoes the command first; wait for the painted palette cells.
          await expect.poll(readTerminalPaletteIndexes.bind(null, page)).toEqual({
            red: [1],
            green: [2],
          });

          const colors = await readTerminalSentinelColors(page);
          const brandFillsOutsideBoundary = await readBrandFillsOutside(page, "terminal-surface");
          expect(new Set(colors.red)).toEqual(new Set([1]));
          expect(new Set(colors.green)).toEqual(new Set([2]));
          expect(brandFillsOutsideBoundary).toEqual([]);
          await expect(terminal).toHaveAttribute("data-functional-color-boundary", "true");
          await expect(terminal).toHaveAttribute("data-functional-color-surface", "terminal");

          manifest.observations = {
            mode: mode.name,
            ansiPaletteIndexes: colors,
            brandFillsOutsideBoundary,
          };
          await attachFunctionalColorEvidence(testInfo, "terminal", manifest.observations);
          manifest.screenshot = await captureCompletionScreenshot(
            page,
            testInfo,
            `terminal-ansi-functional-color-${mode.name}`,
          );
        }
      } catch (error) {
        failure = error;
        manifest.failure = String(error);
      } finally {
        async function clean(label: string, action: () => Promise<void>): Promise<void> {
          try {
            await action();
          } catch (error) {
            manifest.cleanup.errors.push(`${label}: ${String(error)}`);
          }
        }
        if (harness) {
          if (manifest.boundary.terminalId) {
            await clean("kill terminal", async () => {
              const result = await harness!.client.killTerminal(manifest.boundary.terminalId!);
              expect(result.error ?? null).toBeNull();
              manifest.cleanup.terminalKilled = true;
            });
          }
          await clean("remove project", async () => {
            const result = await harness!.client.removeProject(harness!.projectId);
            expect(result.removedWorkspaceIds).toContain(harness!.workspaceId);
            manifest.cleanup.projectRemoved = true;
          });
          await clean("close fixture client", () => harness!.client.close());
          await clean("verify public cleanup", async () => {
            const freshClient = await connectSeedClient({ projectOwnership: "host" });
            try {
              const projects = await freshClient.listProjects();
              const workspaces = await freshClient.fetchWorkspaces();
              const terminals = await freshClient.listTerminals(harness!.tempRepo.path);
              manifest.cleanup.projectAbsentFromFreshClient = true;
              for (const project of projects.projects) {
                if (project.projectId === harness!.projectId) {
                  manifest.cleanup.projectAbsentFromFreshClient = false;
                }
              }
              manifest.cleanup.workspaceAbsentFromFreshClient = true;
              for (const workspace of workspaces.entries) {
                if (workspace.id === harness!.workspaceId) {
                  manifest.cleanup.workspaceAbsentFromFreshClient = false;
                }
              }
              manifest.cleanup.terminalAbsentFromFreshClient = true;
              for (const terminal of terminals.terminals) {
                if (terminal.id === manifest.boundary.terminalId) {
                  manifest.cleanup.terminalAbsentFromFreshClient = false;
                }
              }
              expect(manifest.cleanup.projectAbsentFromFreshClient).toBe(true);
              expect(manifest.cleanup.workspaceAbsentFromFreshClient).toBe(true);
              expect(manifest.cleanup.terminalAbsentFromFreshClient).toBe(true);
            } finally {
              await freshClient.close();
            }
          });
          await clean("remove fixture directory", async () => {
            if (!path.basename(harness!.tempRepo.path).startsWith("quiet-ansi-")) {
              throw new Error(`Unexpected fixture path: ${harness!.tempRepo.path}`);
            }
            await harness!.tempRepo.cleanup();
            manifest.cleanup.fixtureDirectoryRemoved = await absentOnDisk(harness!.tempRepo.path);
            expect(manifest.cleanup.fixtureDirectoryRemoved).toBe(true);
          });
        }
        await retainCompletionManifest(manifest, testInfo);
      }
      if (failure) throw failure;
      expect(manifest.completed, manifest.cleanup.errors.join("\n")).toBe(true);
    });

  test("keeps the terminal file-drop affordance neutral across appearance and width", async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    await page.addInitScript(() => {
      if (!localStorage.getItem("@openkals:app-settings")) {
        localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme: "light" }));
      }
    });

    const modes = [
      { name: "wide-light", theme: "light", width: 1280, height: 800 },
      { name: "compact-light", theme: "light", width: 390, height: 844 },
      { name: "wide-dark", theme: "dark", width: 1280, height: 800 },
      { name: "compact-dark", theme: "dark", width: 390, height: 844 },
    ] as const;
    const harness = await TerminalE2EHarness.create({ tempPrefix: "quiet-terminal-drop-" });
    try {
      await page.setViewportSize({ width: modes[0].width, height: modes[0].height });
      await withTerminalInApp(page, harness, { name: "Neutral file drop" }, async (instance) => {
        for (const [index, mode] of modes.entries()) {
          if (index > 0) {
            await setPersistedTheme(page, mode.theme);
            await page.setViewportSize({ width: 1280, height: 800 });
            await harness.openTerminal(page, { terminalId: instance.id });
            await page.setViewportSize({ width: mode.width, height: mode.height });
          }

          await harness.setupPrompt(page);
          const terminal = harness.terminalSurface(page);
          await terminal.pressSequentially(
            `printf '\\033[31m${ANSI_RED_SENTINEL}\\033[0m \\033[32m${ANSI_GREEN_SENTINEL}\\033[0m\\n'\n`,
            { delay: 0 },
          );
          await waitForTerminalContent(page, hasAnsiSentinels, 10_000);
          await expect.poll(readTerminalPaletteIndexes.bind(null, page)).toEqual({
            red: [1],
            green: [2],
          });
          const ansiColors = await readTerminalSentinelColors(page);

          await startTerminalFileDrag(page);
          const overlay = terminal.locator(":scope > div:last-child");
          try {
            await expect(overlay).toHaveCSS("opacity", "1");
            if (index === 0) {
              await assertTerminalHostOverlaySpendsColorBudget(page, overlay);
            }
            const paint = await readTerminalDropPaint(page);
            const brandFillsOutsideBoundary = await readBrandFillsOutside(page, "terminal-surface");
            const screenshot = testInfo.outputPath(`terminal-drop-${mode.name}.png`);
            await page.screenshot({ path: screenshot });
            await testInfo.attach(`terminal-drop-${mode.name}`, {
              path: screenshot,
              contentType: "image/png",
            });
            const observation = {
              mode,
              paint,
              ansiPaletteIndexes: ansiColors,
              brandFillsOutsideBoundary,
            };
            const manifest = testInfo.outputPath(`terminal-drop-${mode.name}.json`);
            await writeFile(manifest, `${JSON.stringify(observation, null, 2)}\n`);
            await testInfo.attach(`terminal-drop-${mode.name}-manifest`, {
              path: manifest,
              contentType: "application/json",
            });

            expect(paint.opacity).toBe("1");
            for (const color of [paint.fill, ...paint.borderColors]) {
              const [red, green, blue] = cssRgba(color);
              expect(Math.max(red, green, blue) - Math.min(red, green, blue)).toBeLessThanOrEqual(
                3,
              );
            }
            expect(paint.borderWidths).toEqual(["2px", "2px", "2px", "2px"]);
            const root = cssRgba(paint.background);
            const filled = paintedColor(paint.fill, paint.background);
            expect(contrastRatio(filled, root)).toBeGreaterThan(1.2);
            for (const border of paint.borderColors) {
              const paintedBorder = paintedColor(border, `rgb(${filled.join(", ")})`);
              expect(contrastRatio(paintedBorder, filled)).toBeGreaterThan(4.5);
            }
            await expect(overlay).toHaveAttribute("data-testid", "terminal-file-drop-overlay");
            await expect(overlay).toHaveAttribute("data-functional-color-owner", "host-chrome");
            expect(new Set(ansiColors.red)).toEqual(new Set([1]));
            expect(new Set(ansiColors.green)).toEqual(new Set([2]));
            expect(brandFillsOutsideBoundary).toEqual([]);
          } finally {
            await finishTerminalFileDrag(page, "dragleave");
          }
          await expect(overlay).toHaveCSS("opacity", "0");
          const unsupportedDrag = await dispatchUnsupportedTerminalDrag(page);
          expect(unsupportedDrag).toEqual([false, false]);
          await expect(overlay).toHaveCSS("opacity", "0");

          await startTerminalFileDrag(page);
          await expect(overlay).toHaveCSS("opacity", "1");
          await finishTerminalFileDrag(page, "drop");
          await expect(overlay).toHaveCSS("opacity", "0");
        }
      });
    } finally {
      await harness.cleanup();
    }
  });

  for (const mode of DIFF_MODES)
    test(`keeps real Git addition and deletion colors inside neutral diff chrome (${mode.name})`, async ({
      page,
    }, testInfo) => {
      const manifest = await makeCompletionManifest("TC-114");
      let repo: Awaited<ReturnType<typeof createTempGitRepo>> | null = null;
      let client: Awaited<ReturnType<typeof connectSeedClient>> | null = null;
      let failure: unknown = null;
      try {
        expect(manifest.boundary.daemonPort).not.toBe(6767);
        if (!manifest.boundary.daemonHome) throw new Error("Isolated E2E daemon home is missing");
        await page.addInitScript((theme) => {
          localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme }));
        }, mode.theme);
        repo = await createTempGitRepo("quiet-diff-", {
          files: [{ path: "src/status.ts", content: 'export const status = "before";\n' }],
        });
        manifest.boundary.fixturePath = repo.path;
        client = await connectSeedClient();
        await writeFile(path.join(repo.path, "src/status.ts"), 'export const status = "after";\n');
        const created = await client.createWorkspace({
          source: { kind: "directory", path: repo.path },
        });
        if (!created.workspace) throw new Error(created.error ?? "Failed to create diff workspace");
        manifest.boundary.projectId = created.workspace.projectId;
        manifest.boundary.workspaceId = created.workspace.id;

        // Opening the real Changes view proves the workspace has finished hydrating before
        // the responsive resize. The tab row alone can appear before its descriptor does.
        await page.setViewportSize({ width: 1400, height: 900 });
        await page.goto(buildHostWorkspaceRoute(getServerId(), created.workspace.id));
        await waitForWorkspaceTabsVisible(page);
        await openChangesPanel(page);
        await expect(page.getByTestId("git-diff-canvas")).toBeVisible({ timeout: 30_000 });
        await page.setViewportSize(mode.viewport);
        manifest.boundary.viewport = page.viewportSize();
        manifest.boundary.resolvedTheme = await readResolvedTheme(page);
        expect(manifest.boundary.resolvedTheme.saved).toBe(mode.theme);
        expect(manifest.boundary.resolvedTheme.hostChromeBackground).toMatch(mode.neutralChrome);
        await expect(page.getByText("Workspace unavailable", { exact: true })).toBeHidden();
        if (mode.compact) {
          await page.getByTestId("workspace-explorer-toggle").click();
          await page.getByTestId("explorer-tab-changes").click();
        }
        const diffRoot = mode.compact
          ? page.getByTestId("explorer-content-area")
          : page.getByTestId("working-diff-panel");
        await expect(diffRoot.getByTestId("diff-file-0-name")).toHaveText("status.ts", {
          timeout: 30_000,
        });
        const canvas = diffRoot.getByTestId("git-diff-canvas");
        await expect(canvas).toBeVisible({ timeout: 30_000 });

        const semanticPixels = await canvas.evaluate((element, colors) => {
          const canvasElement = element as HTMLCanvasElement;
          const context = canvasElement.getContext("2d");
          if (!context) throw new Error("Diff canvas has no 2D context");
          const pixels = context.getImageData(0, 0, canvasElement.width, canvasElement.height).data;
          const surface = parseHex(colors.surface);
          const addition = blend(parseHex(colors.addition), surface, 0.15);
          const deletion = blend(parseHex(colors.deletion), surface, 0.1);
          return {
            addition: countNear(pixels, addition),
            deletion: countNear(pixels, deletion),
          };

          function parseHex(hex: string): [number, number, number] {
            return [
              Number.parseInt(hex.slice(1, 3), 16),
              Number.parseInt(hex.slice(3, 5), 16),
              Number.parseInt(hex.slice(5, 7), 16),
            ];
          }

          function blend(
            foreground: [number, number, number],
            background: [number, number, number],
            alpha: number,
          ): [number, number, number] {
            return [
              Math.round(foreground[0] * alpha + background[0] * (1 - alpha)),
              Math.round(foreground[1] * alpha + background[1] * (1 - alpha)),
              Math.round(foreground[2] * alpha + background[2] * (1 - alpha)),
            ];
          }

          function countNear(data: Uint8ClampedArray, target: [number, number, number]): number {
            let count = 0;
            for (let offset = 0; offset < data.length; offset += 4) {
              if (
                Math.abs(data[offset] - target[0]) <= 2 &&
                Math.abs(data[offset + 1] - target[1]) <= 2 &&
                Math.abs(data[offset + 2] - target[2]) <= 2 &&
                data[offset + 3] === 255
              ) {
                count += 1;
              }
            }
            return count;
          }
        }, mode.palette);

        expect(semanticPixels.addition).toBeGreaterThan(1_000);
        expect(semanticPixels.deletion).toBeGreaterThan(1_000);
        const headerBackground = await effectiveBackground(page, "changes-header", diffRoot);
        expect(headerBackground).toMatch(mode.neutralChrome);
        const brandFillsOutsideBoundary = await readBrandFillsOutside(page, "git-diff-canvas");
        expect(brandFillsOutsideBoundary).toEqual([]);
        const diffBoundary = diffRoot.getByTestId("git-diff-canvas-root");
        await expect(diffBoundary).toHaveAttribute("data-functional-color-boundary", "true");
        await expect(diffBoundary).toHaveAttribute("data-functional-color-surface", "diff");

        manifest.observations = {
          mode: mode.name,
          semanticPixels,
          neutralHeaderBackground: headerBackground,
          brandFillsOutsideBoundary,
        };
        await attachFunctionalColorEvidence(testInfo, "diff", manifest.observations);
        manifest.screenshot = await captureCompletionScreenshot(
          page,
          testInfo,
          `diff-semantic-functional-color-${mode.name}`,
        );
      } catch (error) {
        failure = error;
        manifest.failure = String(error);
      } finally {
        async function clean(label: string, action: () => Promise<void>): Promise<void> {
          try {
            await action();
          } catch (error) {
            manifest.cleanup.errors.push(`${label}: ${String(error)}`);
          }
        }
        if (client && manifest.boundary.projectId) {
          await clean("remove project", async () => {
            const result = await client!.removeProject(manifest.boundary.projectId!);
            expect(result.removedWorkspaceIds).toContain(manifest.boundary.workspaceId);
            manifest.cleanup.projectRemoved = true;
          });
        }
        if (client) await clean("close fixture client", () => client!.close());
        if (repo) {
          await clean("verify public cleanup", async () => {
            const freshClient = await connectSeedClient({ projectOwnership: "host" });
            try {
              const projects = await freshClient.listProjects();
              const workspaces = await freshClient.fetchWorkspaces();
              manifest.cleanup.projectAbsentFromFreshClient = true;
              for (const project of projects.projects) {
                if (project.projectId === manifest.boundary.projectId) {
                  manifest.cleanup.projectAbsentFromFreshClient = false;
                }
              }
              manifest.cleanup.workspaceAbsentFromFreshClient = true;
              for (const workspace of workspaces.entries) {
                if (workspace.id === manifest.boundary.workspaceId) {
                  manifest.cleanup.workspaceAbsentFromFreshClient = false;
                }
              }
              expect(manifest.cleanup.projectAbsentFromFreshClient).toBe(true);
              expect(manifest.cleanup.workspaceAbsentFromFreshClient).toBe(true);
            } finally {
              await freshClient.close();
            }
          });
          await clean("remove fixture directory", async () => {
            if (!path.basename(repo!.path).startsWith("quiet-diff-")) {
              throw new Error(`Unexpected fixture path: ${repo!.path}`);
            }
            await repo!.cleanup();
            manifest.cleanup.fixtureDirectoryRemoved = await absentOnDisk(repo!.path);
            expect(manifest.cleanup.fixtureDirectoryRemoved).toBe(true);
          });
        }
        await retainCompletionManifest(manifest, testInfo);
      }
      if (failure) throw failure;
      expect(manifest.completed, manifest.cleanup.errors.join("\n")).toBe(true);
    });
});
