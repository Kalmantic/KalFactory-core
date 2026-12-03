import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const APP_SHELL_PATH = path.resolve(process.cwd(), "public/index.html");

async function mountScrollableShell(page: Page): Promise<void> {
  const shell = await readFile(APP_SHELL_PATH, "utf8");
  await page.setContent(shell.replaceAll("%LANG_ISO_CODE%", "en"));
  await page.addStyleTag({
    content: `
      #root { position: relative; }
      #fixture-frame { position: relative; display: flex; flex: 1; min-width: 0; min-height: 0; }
      #factory-panel {
        flex: 1;
        min-width: 0;
        min-height: 0;
        overflow: auto;
        scroll-padding-bottom: 88px;
      }
      #factory-spacer { height: 1120px; }
      #factory-action { margin: 0 16px 88px; scroll-margin-bottom: 88px; }
      #host-composer {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 64px;
        padding: 8px;
        background: white;
        border-top: 1px solid black;
        box-sizing: border-box;
      }
      #host-composer textarea { width: 100%; height: 100%; box-sizing: border-box; }
      #root-overflow-probe { position: absolute; top: calc(100% + 400px); width: 1px; height: 1px; }
    `,
  });
  await page.locator("#root").evaluate((root) => {
    root.innerHTML = `
      <div id="fixture-frame">
        <div id="factory-panel">
          <div id="factory-spacer">Factory content</div>
          <button id="factory-action" type="button">Inspect final Factory job</button>
        </div>
        <div id="host-composer"><textarea aria-label="Factory message">Keep this draft</textarea></div>
      </div>
      <div id="root-overflow-probe" aria-hidden="true"></div>
    `;
  });
}

async function scrollState(page: Page) {
  return await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("#root");
    const panel = document.querySelector<HTMLElement>("#factory-panel");
    const composer = document.querySelector<HTMLElement>("#host-composer");
    const draft = document.querySelector<HTMLTextAreaElement>("#host-composer textarea");
    if (!root || !panel || !composer || !draft) throw new Error("scroll fixture is incomplete");
    const bounds = composer.getBoundingClientRect();
    return {
      root: root.scrollTop,
      document: document.scrollingElement?.scrollTop ?? 0,
      panel: panel.scrollTop,
      composer: { top: bounds.top, bottom: bounds.bottom, height: bounds.height },
      draft: draft.value,
    };
  });
}

async function expectActionReachable(
  page: Page,
  baseline: Awaited<ReturnType<typeof scrollState>>,
) {
  const action = page.getByRole("button", { name: "Inspect final Factory job", exact: true });
  const composer = page.locator("#host-composer");
  const actionBox = await action.boundingBox();
  const composerBox = await composer.boundingBox();
  if (!actionBox || !composerBox) throw new Error("scroll fixture geometry is unavailable");
  expect(actionBox.y + actionBox.height).toBeLessThanOrEqual(composerBox.y);
  expect(
    await action.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return (
        document.elementFromPoint(
          bounds.left + bounds.width / 2,
          bounds.top + bounds.height / 2,
        ) === element
      );
    }),
  ).toBe(true);
  const state = await scrollState(page);
  expect(state.panel).toBeGreaterThan(0);
  expect(state.root).toBe(0);
  expect(state.document).toBe(0);
  expect(state.composer).toEqual(baseline.composer);
  expect(state.draft).toBe("Keep this draft");
}

for (const viewport of [
  { name: "wide", width: 1280, height: 900 },
  { name: "compact", width: 390, height: 844 },
] as const) {
  test(`${viewport.name} shell keeps programmatic and focus scrolling inside the Factory panel`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await mountScrollableShell(page);
    const root = page.locator("#root");
    const panel = page.locator("#factory-panel");
    const action = page.getByRole("button", { name: "Inspect final Factory job", exact: true });
    const baseline = await scrollState(page);
    expect(baseline).toMatchObject({ root: 0, document: 0, panel: 0, draft: "Keep this draft" });
    expect((await action.boundingBox())?.y).toBeGreaterThan(viewport.height);

    await root.evaluate((element) => {
      element.scrollTop = 240;
    });
    await expect(root).toHaveJSProperty("scrollTop", 0);

    await action.scrollIntoViewIfNeeded();
    await expectActionReachable(page, baseline);

    await panel.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Tab");
    await expect(action).toBeFocused();
    await expectActionReachable(page, baseline);
  });
}
