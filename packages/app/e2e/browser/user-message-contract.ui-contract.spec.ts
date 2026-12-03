import { expect, test, type Page } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import {
  composerLocator,
  expectComposerEditable,
  expectComposerVisible,
  fillComposerDraft,
  submitMessage,
} from "../support/helpers/composer";

async function readReplicaCacheInBrowser(): Promise<string | null> {
  function readRequest<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
    });
  }
  const database = await readRequest(indexedDB.open("openkals-replica-cache", 1));
  try {
    const value = await readRequest(
      database
        .transaction("key-value", "readonly")
        .objectStore("key-value")
        .get("@openkals:replica-cache"),
    );
    return typeof value === "string" ? value : null;
  } finally {
    database.close();
  }
}

async function waitForReplicaMessage(page: Page, text: string): Promise<void> {
  await expect
    .poll(async () => (await page.evaluate(readReplicaCacheInBrowser))?.includes(text) ?? false)
    .toBe(true);
}

async function expectUserMessageCount(page: Page, expected: number): Promise<void> {
  await expect(page.getByTestId("user-message")).toHaveCount(expected, { timeout: 15_000 });
}

async function expectIdleComposer(page: Page): Promise<void> {
  await expectComposerEditable(page);
  await expect(page.getByRole("button", { name: /stop|cancel/i })).toHaveCount(0, {
    timeout: 15_000,
  });
}

async function expectNoLoadingRegressionAfterIdle(page: Page): Promise<void> {
  await expectIdleComposer(page);
  await page.waitForTimeout(1_000);
  await expectIdleComposer(page);
}

test.describe("User message UI contract", () => {
  test("dedupes mock provider user_message echoes across multi-turn sends", async ({ page }) => {
    const session = await seedMockAgentWorkspace({
      repoPrefix: "user-message-contract-e2e-",
      title: "User message contract e2e",
    });
    const prompts = [
      "emit 1 coalesced agent stream updates for user message contract turn one.",
      "emit 1 coalesced agent stream updates for user message contract turn two.",
      "emit 1 coalesced agent stream updates for user message contract turn three.",
    ];

    try {
      await openAgentRoute(page, session);
      await expectComposerVisible(page);

      for (let index = 0; index < prompts.length; index += 1) {
        const prompt = prompts[index]!;
        await submitMessage(page, prompt);
        await expect(page.getByText(prompt, { exact: true })).toBeVisible({ timeout: 15_000 });
        await expect(page.getByText("stress-update-0", { exact: true }).first()).toBeVisible({
          timeout: 15_000,
        });
        await expectUserMessageCount(page, index + 1);
        await expectNoLoadingRegressionAfterIdle(page);
      }

      await fillComposerDraft(page, "append");
      await composerLocator(page).evaluate((element) => element.blur());
      await expectUserMessageCount(page, 3);
      await expectIdleComposer(page);
    } finally {
      await session.cleanup();
    }
  });

  test("authorship stays readable after reload on desktop and compact layouts", async ({
    page,
  }, testInfo) => {
    const session = await seedMockAgentWorkspace({
      repoPrefix: "message-authorship-e2e-",
      title: "Message authorship",
      initialPrompt: "emit 1 coalesced agent stream updates for the authorship check.",
    });
    try {
      await session.client.waitForAgentUpsert(session.agentId, (agent) => agent.status === "idle");
      await openAgentRoute(page, session);
      const author = page.getByTestId("message-author");
      const tooltip = page.getByTestId("message-author-tooltip");
      await waitForReplicaMessage(
        page,
        "emit 1 coalesced agent stream updates for the authorship check.",
      );
      for (const { width, theme } of [
        { width: 1280, theme: "light" },
        { width: 390, theme: "dark" },
      ]) {
        await page.evaluate((nextTheme) => {
          const key = "@openkals:app-settings";
          localStorage.setItem(
            key,
            JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), theme: nextTheme }),
          );
        }, theme);
        await page.setViewportSize({ width, height: 900 });
        await page.reload();
        await expectUserMessageCount(page, 1);
        await expect(author).toHaveCount(1);
        await expect(author).toBeVisible();
        await expect(author).toHaveAccessibleName("Message from Unverified device");
        if (width === 1280) await author.hover();
        else await author.click({ delay: 650 });
        await expect(tooltip).toContainText("Message from Unverified device");
        await expect(tooltip).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath(`authorship-${width}.png`) });
        await page.keyboard.press("Escape");
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        ).toBe(true);
      }
    } finally {
      await session.cleanup();
    }
  });
});
