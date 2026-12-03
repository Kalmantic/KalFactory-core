import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { openSettings } from "../support/helpers/app";
import { getE2EDaemonPort, wsRoutePatternForPort } from "../support/helpers/daemon-port";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { auditQuietFactoryColorBudget } from "../support/helpers/quiet-factory-color-budget";
import {
  addDirectHostFromSettings,
  openSettingsHostSection,
  selectSettingsHost,
} from "../support/helpers/settings";

const SNAPSHOT = [
  { provider: "mock", label: "Mock", status: "ready", enabled: false },
  { provider: "codex", label: "Codex", status: "error", enabled: true, error: "Sign in required" },
  { provider: "claude", label: "Claude", status: "ready", enabled: true },
] as const;
const ROW_LABELS = ["Claude", "Codex", "Mock"] as const;
const CELLS = [
  { name: "wide-light", width: 1280, height: 800, theme: "light", fontSize: 14 },
  { name: "wide-dark", width: 1280, height: 800, theme: "dark", fontSize: 14 },
  { name: "compact-light", width: 390, height: 844, theme: "light", fontSize: 14 },
  { name: "compact-dark", width: 390, height: 844, theme: "dark", fontSize: 14 },
  {
    name: "compact-dark-high-text-grayscale",
    width: 390,
    height: 844,
    theme: "dark",
    fontSize: 21,
  },
] as const;
type Cell = (typeof CELLS)[number];

async function installProviderSnapshot(page: Page, port: number): Promise<void> {
  const generatedAt = new Date().toISOString();
  // Only the snapshot is test-supplied. Registration, disconnection, query
  // retention, and rendering cross the real browser/isolated-daemon boundary.
  await page.routeWebSocket(wsRoutePatternForPort(String(port)), (browserSocket) => {
    const daemonSocket = browserSocket.connectToServer();
    browserSocket.onMessage((message) => {
      if (typeof message === "string") {
        const envelope = JSON.parse(message) as {
          message?: { type?: string; requestId?: string };
        };
        if (envelope.message?.type === "get_providers_snapshot_request") {
          browserSocket.send(
            JSON.stringify({
              type: "session",
              message: {
                type: "get_providers_snapshot_response",
                payload: {
                  requestId: envelope.message.requestId,
                  generatedAt,
                  entries: SNAPSHOT.map((entry) => ({
                    ...entry,
                    modes: [],
                    defaultModeId: null,
                    models: [],
                  })),
                },
              },
            }),
          );
          return;
        }
      }
      daemonSocket.send(message);
    });
    daemonSocket.onMessage((message) => browserSocket.send(message));
  });
}

function providerRow(page: Page, label: string, status: string): Locator {
  return page.getByRole("button", { name: `${label} provider details · ${status}`, exact: true });
}

async function expectRows(page: Page, status: string): Promise<Locator[]> {
  const rows = ROW_LABELS.map((label) => providerRow(page, label, status));
  for (const row of rows) await expect(row).toBeVisible();
  const names = await page
    .getByTestId("host-page-providers-card")
    .getByRole("button", { name: /provider details ·/ })
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label")));
  expect(names).toEqual(ROW_LABELS.map((label) => `${label} provider details · ${status}`));
  return rows;
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (!channels || channels.length !== 3) throw new Error(`Unsupported color ${color}`);
    const linear = channels.map((value) => {
      const normalized = value / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  };
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function focusRetryWithKeyboard(page: Page, retry: Locator): Promise<void> {
  await retry.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await page.keyboard.press("Tab");
    if (await retry.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("Provider Retry was not reachable by keyboard in 100 Tab presses");
}

async function observeOfflineCell(page: Page, cell: Cell) {
  await page.setViewportSize({ width: cell.width, height: cell.height });
  await page.emulateMedia({ colorScheme: cell.theme, reducedMotion: "reduce" });
  const panel = cell.theme === "light" ? "rgb(241, 244, 235)" : "rgb(42, 37, 25)";
  const hairline = cell.theme === "light" ? "rgb(222, 227, 213)" : "rgb(58, 54, 40)";

  const rows = await expectRows(page, "Offline");
  const retry = page.getByTestId("providers-host-offline").getByRole("button", {
    name: "Retry",
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(retry).toHaveAccessibleName("Retry");
  await focusRetryWithKeyboard(page, retry);
  await expect(retry).toBeFocused();

  const rowAudits = [];
  for (const [index, row] of rows.entries()) {
    const label = ROW_LABELS[index];
    const toggle = page.getByRole("switch", { name: `Enable ${label}`, exact: true });
    await expect(row).toHaveAttribute("aria-disabled", "true");
    await expect(toggle).toBeDisabled();
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport({ ratio: 1 });
    const computed = await row.evaluate((element, name) => {
      const card = element.parentElement;
      const leaves = [...element.querySelectorAll<HTMLElement>("*")].filter(
        (node) => node.children.length === 0,
      );
      const nameNode = leaves.find((node) => node.textContent?.trim() === name);
      const statusNode = leaves.find((node) => node.textContent?.trim() === "Offline");
      if (!card || !nameNode || !statusNode) throw new Error(`Missing provider row text: ${name}`);
      const cardStyle = getComputedStyle(card);
      const rowStyle = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        label: name,
        status: statusNode.textContent?.trim(),
        rowName: element.getAttribute("aria-label"),
        cardBackground: cardStyle.backgroundColor,
        cardRadius: cardStyle.borderRadius,
        cardShadow: cardStyle.boxShadow,
        separatorWidth: rowStyle.borderTopWidth,
        separatorColor: rowStyle.borderTopColor,
        labelColor: getComputedStyle(nameNode).color,
        statusColor: getComputedStyle(statusNode).color,
        labelFontSize: getComputedStyle(nameNode).fontSize,
        statusFontSize: getComputedStyle(statusNode).fontSize,
        left: rect.left,
        right: rect.right,
        viewportWidth: document.documentElement.clientWidth,
      };
    }, label);
    expect(computed.cardBackground).toBe(panel);
    expect(computed.cardRadius).toBe("0px");
    expect(computed.cardShadow).toBe("none");
    expect(computed.separatorWidth).toBe(index === 0 ? "0px" : "1px");
    if (index > 0) expect(computed.separatorColor).toBe(hairline);
    expect(contrastRatio(computed.labelColor, panel)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(computed.statusColor, panel)).toBeGreaterThanOrEqual(4.5);
    expect(computed.left).toBeGreaterThanOrEqual(0);
    expect(computed.right).toBeLessThanOrEqual(computed.viewportWidth + 1);
    if (cell.fontSize === 21) {
      expect(Number.parseFloat(computed.labelFontSize)).toBeGreaterThanOrEqual(21);
      expect(Number.parseFloat(computed.statusFontSize)).toBeGreaterThanOrEqual(21);
    }
    rowAudits.push({
      ...computed,
      labelContrast: contrastRatio(computed.labelColor, panel),
      statusContrast: contrastRatio(computed.statusColor, panel),
      switchName: await toggle.getAttribute("aria-label"),
      switchDisabled: await toggle.getAttribute("aria-disabled"),
    });
  }

  const overflow = await page.evaluate(() => ({
    viewportWidth: document.documentElement.clientWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth + 1);
  expect(overflow.bodyWidth).toBeLessThanOrEqual(overflow.viewportWidth + 1);
  const colorBudget = await auditQuietFactoryColorBudget(page);
  expect(colorBudget.lemon).toEqual([]);
  expect(colorBudget.tangerine).toEqual([]);
  await retry.scrollIntoViewIfNeeded();
  await expect(retry).toBeInViewport({ ratio: 1 });
  return {
    cell,
    rows: rowAudits,
    overflow,
    colorBudget,
    retryName: await retry.getAttribute("aria-label"),
  };
}

async function runOfflineMatrix(page: Page, cells: readonly Cell[]): Promise<void> {
  const evidenceRoot = path.join(homedir(), "OpenkTest", "tc110-providers");
  await mkdir(evidenceRoot, { recursive: true });
  const evidenceDirectory = await mkdtemp(path.join(evidenceRoot, "run-"));
  const connectedRows: string[] = [];
  const observations: unknown[] = [];
  const screenshots: { file: string; sha256: string }[] = [];
  const capture = async (name: string) => {
    const file = path.join(evidenceDirectory, `${name}.png`);
    const bytes = await page.screenshot({ path: file, fullPage: true });
    screenshots.push({ file, sha256: createHash("sha256").update(bytes).digest("hex") });
  };

  const daemon = await startIsolatedHostDaemon("settings-providers-offline-rows");
  try {
    expect(daemon.port).not.toBe(6767);
    await installProviderSnapshot(page, daemon.port);
    await page.routeWebSocket(wsRoutePatternForPort(getE2EDaemonPort()), async (ws) => {
      await ws.close({ code: 1008, reason: "Local test host is disconnected." });
    });

    await page.goto("/");
    await openSettings(page);
    await addDirectHostFromSettings(page, { host: "127.0.0.1", port: daemon.port });
    await selectSettingsHost(page, daemon.serverId);
    await openSettingsHostSection(page, daemon.serverId, "providers");
    for (const [label, status] of [
      ["Claude", "Ready"],
      ["Codex", "Needs attention"],
      ["Mock", "Disabled"],
    ] as const) {
      const row = providerRow(page, label, status);
      await expect(row).toBeVisible();
      await expect(row.getByText(status, { exact: true })).toBeVisible();
      connectedRows.push((await row.getAttribute("aria-label")) ?? "");
    }
    await capture("connected-before-offline");

    await daemon.close();
    await expect(page.getByTestId("providers-host-offline")).toBeVisible();
    for (const cell of cells) {
      const grayscale = cell.name.endsWith("grayscale")
        ? await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" })
        : null;
      try {
        observations.push(await observeOfflineCell(page, cell));
        await capture(`offline-${cell.name}`);
      } finally {
        if (grayscale)
          await grayscale.evaluate((element) => element.parentNode?.removeChild(element));
      }
    }

    await page.getByTestId("providers-host-offline").getByRole("button", { name: "Retry" }).click();
    await expect(page.getByTestId("providers-host-offline")).toBeVisible();
    await expectRows(page, "Offline");
  } finally {
    await writeFile(
      path.join(evidenceDirectory, "manifest.json"),
      `${JSON.stringify(
        {
          boundary:
            "real browser and isolated daemon; only provider snapshot response is test-supplied",
          suppliedSnapshot: SNAPSHOT,
          connectedRows,
          observations,
          screenshots,
        },
        null,
        2,
      )}\n`,
    );
    console.log(`TC110_PROVIDERS_EVIDENCE=${evidenceDirectory}`);
    await daemon.close().catch(() => undefined);
  }
}

test.describe("Provider settings with a disconnected host", () => {
  test.describe.configure({ timeout: 240_000 });

  test("retains three provider rows across Light/Dark and wide/compact viewports", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.addInitScript(() => {
      localStorage.setItem(
        "@openkals:app-settings",
        JSON.stringify({ theme: "auto", uiBaseFontSize: 14 }),
      );
    });
    await runOfflineMatrix(page, CELLS.slice(0, 4));
  });

  test("keeps compact Dark provider rows reachable at 21px in grayscale", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.addInitScript(() => {
      localStorage.setItem(
        "@openkals:app-settings",
        JSON.stringify({ theme: "auto", uiBaseFontSize: 21 }),
      );
    });
    await runOfflineMatrix(page, [CELLS[4]]);
  });
});
