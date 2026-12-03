import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";
import {
  expectNewWorkspaceDraft,
  fillNewWorkspaceDraft,
  openNewWorkspaceComposer,
} from "../support/helpers/new-workspace";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import {
  attachButton,
  expectChatComposerActive,
  expectTerminalComposerActive,
  fillTerminalPrompt,
  launchTrigger,
  patchTerminalProfiles,
  seedTerminalProfiles,
  selectChatLaunch,
  selectLaunchOption,
  terminalPromptInput,
  terminalCommandPreview,
  terminalLaunchSubmit,
  type TerminalProfile,
  type TerminalProfileSeed,
} from "../support/helpers/new-workspace-launch";

const PROFILE: TerminalProfile = {
  id: "e2e-composer-profile",
  name: "Composer Profile",
  command: "/bin/echo",
  args: ["{{{prompt}}}"],
};
const BARE_PROFILE: TerminalProfile = {
  id: "e2e-composer-bare-profile",
  name: "Static Composer Profile",
  command: "/bin/echo",
  args: ["font-boundary-preview"],
};
const APP_SETTINGS_KEY = "@openkals:app-settings";
const UI_FAMILY = "Arial, sans-serif";
const CODE_FAMILY = '"Courier New", monospace';

async function fontSample(locator: Locator) {
  return locator.evaluate((element) => ({
    fontFamily: getComputedStyle(element).fontFamily,
    pmono: element.getAttribute("data-pmono"),
    composerInput: element.getAttribute("data-composer-input"),
    text: element instanceof HTMLTextAreaElement ? element.value : element.textContent?.trim(),
  }));
}

async function expectFontRole(locator: Locator, family: string, monospace: boolean) {
  await expect(locator).toBeVisible();
  await expect(locator).toHaveCSS("font-family", family);
  await expect.poll(async () => (await fontSample(locator)).pmono).toBe(monospace ? "" : null);
  return fontSample(locator);
}

test.describe("New workspace: the composer is one control in two modes", () => {
  let workspace: SeededWorkspace;
  let profileSeed: TerminalProfileSeed;

  test.beforeEach(async () => {
    workspace = await seedWorkspace({ repoPrefix: "launch-composer-" });
    profileSeed = await seedTerminalProfiles([PROFILE]);
  });

  test.afterEach(async () => {
    await profileSeed.restore();
    await workspace?.cleanup();
  });

  test("switching launch target does not leak draft text between chat and terminal, and drops the chat-only controls", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await gotoAppShell(page);
    await waitForSidebarHydration(page);

    await openNewWorkspaceComposer(page, {
      projectKey: workspace.projectKey,
      projectDisplayName: workspace.projectDisplayName,
    });

    await test.step("a chat draft does not leak into the terminal prompt", async () => {
      await fillNewWorkspaceDraft(page, "a chat-only draft");
      await selectLaunchOption(page, PROFILE.id);
      await expectTerminalComposerActive(page);
      await expect(terminalPromptInput(page)).toHaveValue("");
    });

    await test.step("the attachment button and mic are absent in terminal mode, and the submit button is inside the same surface", async () => {
      await expect(attachButton(page)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Start dictation" })).toHaveCount(0);
      await expect(
        page.locator('[data-testid="message-input-root"]:visible').getByRole("button", {
          name: "Launch",
        }),
      ).toBeVisible();
    });

    await test.step("a terminal draft does not leak back into chat, which keeps its own draft", async () => {
      await fillTerminalPrompt(page, "a terminal-only draft");
      await selectChatLaunch(page);
      await expectChatComposerActive(page);
      await expectNewWorkspaceDraft(page, "a chat-only draft");
    });

    await test.step("each side keeps its own draft across toggles, without either leaking into the other", async () => {
      await selectLaunchOption(page, PROFILE.id);
      await expectTerminalComposerActive(page);
      await expect(terminalPromptInput(page)).toHaveValue("a terminal-only draft");
    });
  });

  test("compiled App/Code font roles survive chat, editable terminal and read-only terminal modes", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await patchTerminalProfiles([PROFILE, BARE_PROFILE]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoAppShell(page);
    const previousSettings = await page.evaluate(
      (key) => localStorage.getItem(key),
      APP_SETTINGS_KEY,
    );
    const cells = [];
    try {
      for (const theme of ["light", "dark"] as const) {
        await page.evaluate(
          ({ key, theme: selectedTheme, uiFontFamily, monoFontFamily }) => {
            const current = JSON.parse(localStorage.getItem(key) ?? "{}");
            localStorage.setItem(
              key,
              JSON.stringify({ ...current, theme: selectedTheme, uiFontFamily, monoFontFamily }),
            );
          },
          { key: APP_SETTINGS_KEY, theme, uiFontFamily: UI_FAMILY, monoFontFamily: CODE_FAMILY },
        );
        await page.reload();
        await waitForSidebarHydration(page);
        await openNewWorkspaceComposer(page, {
          projectKey: workspace.projectKey,
          projectDisplayName: workspace.projectDisplayName,
        });
        await selectChatLaunch(page);
        const chat = page.locator(
          '[data-testid="message-input-root"]:visible textarea[data-composer-input]',
        );
        await fillNewWorkspaceDraft(page, "chat font boundary draft");
        const chatSample = await expectFontRole(chat, UI_FAMILY, false);
        const chatControls = await expectFontRole(launchTrigger(page), UI_FAMILY, false);

        await selectLaunchOption(page, PROFILE.id);
        await fillTerminalPrompt(page, "terminal font boundary draft");
        const editableSample = await expectFontRole(terminalPromptInput(page), CODE_FAMILY, true);
        expect(editableSample.composerInput).toBe("");
        const terminalControls = await expectFontRole(terminalLaunchSubmit(page), UI_FAMILY, false);
        const editableScreenshot = testInfo.outputPath(`compiled-composer-${theme}-editable.png`);
        await page.screenshot({ path: editableScreenshot });
        await testInfo.attach(`${theme}-editable`, {
          path: editableScreenshot,
          contentType: "image/png",
        });

        await selectLaunchOption(page, BARE_PROFILE.id);
        await expect(terminalPromptInput(page)).toHaveCount(0);
        const readonlySample = await expectFontRole(
          terminalCommandPreview(page),
          CODE_FAMILY,
          true,
        );
        expect(readonlySample.text).toBe("/bin/echo font-boundary-preview");
        const readonlyControls = await expectFontRole(launchTrigger(page), UI_FAMILY, false);
        const readonlyScreenshot = testInfo.outputPath(`compiled-composer-${theme}-readonly.png`);
        await page.screenshot({ path: readonlyScreenshot });
        await testInfo.attach(`${theme}-readonly`, {
          path: readonlyScreenshot,
          contentType: "image/png",
        });

        await selectChatLaunch(page);
        const restoredChat = await expectFontRole(chat, UI_FAMILY, false);
        await expectNewWorkspaceDraft(page, "chat font boundary draft");
        await expect(attachButton(page)).toBeVisible();
        cells.push({
          theme,
          chat: chatSample,
          chatControls,
          editable: editableSample,
          terminalControls,
          readonly: readonlySample,
          readonlyControls,
          restoredChat,
          screenshots: [editableScreenshot, readonlyScreenshot],
        });
      }
      const receiptPath = testInfo.outputPath("compiled-composer-font-receipt.json");
      await writeFile(
        receiptPath,
        JSON.stringify(
          {
            schemaVersion: 1,
            source: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
            boundary:
              "actual Metro renderer and production Unistyles; no terminal/provider launched",
            settings: { uiFontFamily: UI_FAMILY, monoFontFamily: CODE_FAMILY },
            cells,
          },
          null,
          2,
        ),
      );
      await testInfo.attach("compiled-composer-font-receipt", {
        path: receiptPath,
        contentType: "application/json",
      });
    } finally {
      await page.evaluate(
        ({ key, previous }) => {
          if (previous === null) localStorage.removeItem(key);
          else localStorage.setItem(key, previous);
        },
        { key: APP_SETTINGS_KEY, previous: previousSettings },
      );
    }
  });
});
