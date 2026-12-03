import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { getE2EDaemonPort } from "../support/helpers/daemon-port";
import { openSettingsSection } from "../support/helpers/settings";

const SETTINGS_KEY = "@openkals:app-settings";
const SOURCE_FILES = [
  "src/navigation/appearance-route-boundary.tsx",
  "src/components/appearance-style-boundary.tsx",
  "src/screens/settings/appearance/appearance-section.tsx",
  "src/screens/settings/settings-section.tsx",
  "src/screens/settings/appearance/font-size-drafts.ts",
  "e2e/browser/appearance-web-focus.spec.ts",
];

async function typography(page: import("@playwright/test").Page) {
  const fontSize = async (locator: import("@playwright/test").Locator) =>
    locator.evaluate((element) => getComputedStyle(element).fontSize);
  return {
    themeHeader: await fontSize(page.getByText("Theme", { exact: true }).first()),
    sizeLabel: await fontSize(page.getByText("Size", { exact: true })),
    codeLabel: await fontSize(page.getByText("Code size", { exact: true })),
    sizeInput: await fontSize(page.getByLabel("Size", { exact: true })),
    codeInput: await fontSize(page.getByLabel("Code font size", { exact: true })),
    preview: await page.getByTestId("appearance-preview-row-c-0").evaluate((row) => {
      const text = row.firstElementChild;
      if (!text) throw new Error("Appearance preview text is missing");
      return getComputedStyle(text).fontSize;
    }),
  };
}

async function unistylesChildSelectors(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const rules: CSSRule[] = [];
    for (const sheet of document.styleSheets) {
      try {
        for (const rule of sheet.cssRules) rules.push(rule);
      } catch {
        // Cross-origin stylesheets are not inspectable here.
      }
    }
    return rules
      .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
      .filter((rule) => /\.unistyles_\S*\s*>\s*\*/.test(rule.selectorText))
      .map((rule) => ({
        selector: rule.selectorText,
        cssText: rule.cssText,
        owners: [...document.querySelectorAll(rule.selectorText.split(" > *")[0])].map(
          (element) => ({
            tag: element.tagName,
            className: element.className,
            testID: element.getAttribute("data-testid"),
            inputLabel: element.querySelector("input")?.getAttribute("aria-label"),
            parent: element.parentElement?.outerHTML.slice(0, 500),
          }),
        ),
      }))
      .sort((a, b) => a.selector.localeCompare(b.selector));
  });
}

async function sourceHashes() {
  return Object.fromEntries(
    await Promise.all(
      SOURCE_FILES.map(async (file) => [
        file,
        createHash("sha256")
          .update(await readFile(path.join(process.cwd(), file)))
          .digest("hex"),
      ]),
    ),
  );
}

test("TC-118 web keeps Code focused after one-click transfer from a successful Size save", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const daemonPort = getE2EDaemonPort();
  expect(daemonPort).not.toBe("6767");
  const baseRevision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: path.resolve(process.cwd(), "../.."),
    encoding: "utf8",
  }).trim();
  const hashesBefore = await sourceHashes();
  const artifactRoot = testInfo.outputPath("appearance-web-focus");
  await mkdir(artifactRoot, { recursive: true });

  const browserLogs: string[] = [];
  page.on("console", (message) =>
    browserLogs.push(`[console:${message.type()}] ${message.text()}`),
  );
  page.on("pageerror", (error) => browserLogs.push(`[pageerror] ${error.stack ?? error.message}`));

  const observations = [];
  for (const theme of ["light", "dark"] as const) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.goto("/settings");
    await openSettingsSection(page, "appearance");
    await page.evaluate(
      ({ key, selectedTheme }) => {
        const current = JSON.parse(localStorage.getItem(key) ?? "{}");
        localStorage.setItem(
          key,
          JSON.stringify({
            ...current,
            theme: selectedTheme,
            uiBaseFontSize: 14,
            codeFontSize: 12,
          }),
        );
      },
      { key: SETTINGS_KEY, selectedTheme: theme },
    );
    await page.reload();
    await openSettingsSection(page, "appearance");

    const size = page.getByLabel("Size", { exact: true });
    const code = page.getByLabel("Code font size", { exact: true });
    await expect(size).toHaveValue("14");
    await expect(code).toHaveValue("12");
    const typographyBefore = await typography(page);
    const childSelectorsBefore = await unistylesChildSelectors(page);
    expect(typographyBefore).toMatchObject({
      themeHeader: "12px",
      sizeLabel: "14px",
      codeLabel: "14px",
      sizeInput: "14px",
      codeInput: "14px",
      preview: "12px",
    });

    await page.evaluate(() => {
      const findInput = (label: string) =>
        document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      const initialSize = findInput("Size");
      const initialCode = findInput("Code font size");
      if (!initialSize || !initialCode) throw new Error("Appearance numeric inputs not mounted");
      const identities = new WeakMap<Element, number>();
      let nextIdentity = 1;
      const id = (element: Element | null) => {
        if (!element) return null;
        let assigned = identities.get(element);
        if (!assigned) {
          assigned = nextIdentity++;
          identities.set(element, assigned);
        }
        return assigned;
      };
      const events: Array<Record<string, unknown>> = [];
      const sample = () => {
        const currentSize = findInput("Size");
        const currentCode = findInput("Code font size");
        const active = document.activeElement;
        return {
          activeTag: active?.tagName ?? null,
          activeLabel: active?.getAttribute("aria-label") ?? null,
          activeIsCode: active === currentCode,
          initialSizeId: id(initialSize),
          currentSizeId: id(currentSize),
          initialCodeId: id(initialCode),
          currentCodeId: id(currentCode),
          originalSizeConnected: initialSize.isConnected,
          originalCodeConnected: initialCode.isConnected,
          codeNodeReplaced: currentCode !== initialCode,
          sizeValue: currentSize?.value ?? null,
          codeValue: currentCode?.value ?? null,
        };
      };
      const onFocus = (event: FocusEvent) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        events.push({
          kind: event.type,
          at: performance.now(),
          targetId: id(target),
          targetLabel: target.getAttribute("aria-label"),
          sample: sample(),
        });
      };
      document.addEventListener("focusin", onFocus, true);
      document.addEventListener("focusout", onFocus, true);
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function setItem(key, value) {
        originalSetItem.call(this, key, value);
        if (key === "@openkals:app-settings") {
          const saved = JSON.parse(value);
          events.push({
            kind: "storage-write-success",
            at: performance.now(),
            savedSizes: {
              uiBaseFontSize: saved.uiBaseFontSize,
              codeFontSize: saved.codeFontSize,
            },
            sample: sample(),
          });
        }
      };
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          const changes = [...mutation.removedNodes, ...mutation.addedNodes]
            .filter((node): node is Element => node instanceof Element)
            .filter(
              (element) =>
                element.matches('input[aria-label="Size"], input[aria-label="Code font size"]') ||
                element.querySelector(
                  'input[aria-label="Size"], input[aria-label="Code font size"]',
                ),
            )
            .map((element) => ({
              id: id(element),
              tag: element.tagName,
              connected: element.isConnected,
            }));
          if (changes.length > 0) {
            events.push({ kind: "mutation", at: performance.now(), changes, sample: sample() });
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const host = window as Window & {
        tc118FocusProbe?: {
          events: typeof events;
          sample: typeof sample;
          mark: (label: string) => void;
          stop: () => void;
        };
      };
      host.tc118FocusProbe = {
        events,
        sample,
        mark: (label) =>
          events.push({ kind: "mark", label, at: performance.now(), sample: sample() }),
        stop: () => {
          observer.disconnect();
          Storage.prototype.setItem = originalSetItem;
          document.removeEventListener("focusin", onFocus, true);
          document.removeEventListener("focusout", onFocus, true);
        },
      };
      host.tc118FocusProbe.mark("probe-installed");
    });

    await size.fill("19");
    const before = await page.evaluate(() => {
      const probe = (
        window as Window & {
          tc118FocusProbe?: { sample: () => unknown; mark: (label: string) => void };
        }
      ).tc118FocusProbe;
      if (!probe) throw new Error("Focus probe missing");
      probe.mark("size-draft-filled");
      return probe.sample();
    });
    const beforeFile = `${theme}-before-size-to-code.png`;
    const beforeImage = await page.screenshot({
      path: path.join(artifactRoot, beforeFile),
      fullPage: true,
    });

    await code.click();
    await expect
      .poll(() =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? "{}").uiBaseFontSize,
          SETTINGS_KEY,
        ),
      )
      .toBe(19);
    await page.evaluate(async () => {
      await new Promise<number>((resolve) => requestAnimationFrame(resolve));
      await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    });
    const after = await page.evaluate(() => {
      const probe = (
        window as Window & {
          tc118FocusProbe?: { sample: () => unknown; mark: (label: string) => void };
        }
      ).tc118FocusProbe;
      if (!probe) throw new Error("Focus probe missing after Size commit");
      probe.mark("after-successful-size-save-and-two-frames");
      return probe.sample();
    });
    const typographyAfterSize = await typography(page);
    const childSelectorsAfterSize = await unistylesChildSelectors(page);
    await writeFile(
      path.join(artifactRoot, `${theme}-unistyles-child-selectors.json`),
      JSON.stringify({ before: childSelectorsBefore, after: childSelectorsAfterSize }, null, 2),
    );
    expect(
      childSelectorsAfterSize.flatMap((rule) => rule.owners.map((owner) => owner.inputLabel)),
    ).toEqual(["Search settings"]);
    expect(typographyAfterSize).toMatchObject({
      themeHeader: "16px",
      sizeLabel: "19px",
      codeLabel: "19px",
      sizeInput: "19px",
      codeInput: "19px",
      preview: "12px",
    });
    await expect(code).toBeFocused();
    await code.fill("18");
    await code.press("Tab");
    await expect
      .poll(() =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? "{}").codeFontSize,
          SETTINGS_KEY,
        ),
      )
      .toBe(18);
    await expect(code).toHaveValue("18");
    const typographyAfterCode = await typography(page);
    expect(typographyAfterCode.preview).toBe("18px");
    const afterFile = `${theme}-after-size-to-code.png`;
    const afterImage = await page.screenshot({
      path: path.join(artifactRoot, afterFile),
      fullPage: true,
    });
    const lifecycle = await page.evaluate(() => {
      const probe = (
        window as Window & {
          tc118FocusProbe?: { events: Array<Record<string, unknown>>; stop: () => void };
        }
      ).tc118FocusProbe;
      if (!probe) throw new Error("Focus probe missing at lifecycle readout");
      probe.stop();
      return probe.events;
    });
    const savedSizes = await page.evaluate((key) => {
      const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
      return { uiBaseFontSize: settings.uiBaseFontSize, codeFontSize: settings.codeFontSize };
    }, SETTINGS_KEY);
    expect(savedSizes).toEqual({ uiBaseFontSize: 19, codeFontSize: 18 });

    await page.reload();
    await openSettingsSection(page, "appearance");
    await expect(size).toHaveValue("19");
    await expect(code).toHaveValue("18");
    expect(await typography(page)).toMatchObject({
      themeHeader: "16px",
      sizeLabel: "19px",
      codeLabel: "19px",
      sizeInput: "19px",
      codeInput: "19px",
      preview: "18px",
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
    await expect(size).toHaveValue("19");
    await size.fill("21");
    await expect(size).toHaveValue("21");
    await code.click();
    await expect(code).toBeFocused();
    await expect
      .poll(() =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? "{}").uiBaseFontSize,
          SETTINGS_KEY,
        ),
      )
      .toBe(21);
    await code.fill("22");
    await code.press("Tab");
    await expect
      .poll(() =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? "{}").codeFontSize,
          SETTINGS_KEY,
        ),
      )
      .toBe(22);
    const compactGeometry = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
    }));
    expect(compactGeometry.documentWidth).toBeLessThanOrEqual(compactGeometry.viewportWidth);
    const compactFile = `${theme}-compact-21px.png`;
    const compactImage = await page.screenshot({
      path: path.join(artifactRoot, compactFile),
      fullPage: true,
    });
    observations.push({
      theme,
      before,
      after,
      savedSizes,
      typographyBefore,
      typographyAfterSize,
      typographyAfterCode,
      childSelectorsBefore,
      childSelectorsAfterSize,
      compactGeometry,
      lifecycle,
      screenshots: [
        { file: beforeFile, sha256: createHash("sha256").update(beforeImage).digest("hex") },
        { file: afterFile, sha256: createHash("sha256").update(afterImage).digest("hex") },
        { file: compactFile, sha256: createHash("sha256").update(compactImage).digest("hex") },
      ],
    });
  }

  const hashesAfter = await sourceHashes();
  await writeFile(path.join(artifactRoot, "lifecycle.json"), JSON.stringify(observations, null, 2));
  await writeFile(path.join(artifactRoot, "browser-console.log"), `${browserLogs.join("\n")}\n`);
  await writeFile(
    path.join(artifactRoot, "completion.json"),
    JSON.stringify(
      {
        case: "TC-118 web successful Size save one-click Code focus",
        test: testInfo.title,
        baseRevision,
        sourceHashesBefore: hashesBefore,
        sourceHashesAfter: hashesAfter,
        daemonPort,
        daemonHome: process.env.E2E_OPENKALS_HOME,
        expected: "Code remains focused after the Size write commits",
        observed: observations.map(
          ({
            theme,
            after,
            savedSizes,
            typographyAfterSize,
            typographyAfterCode,
            compactGeometry,
            childSelectorsAfterSize,
          }) => ({
            theme,
            after,
            savedSizes,
            typographyAfterSize,
            typographyAfterCode,
            compactGeometry,
            childSelectorsAfterSize,
          }),
        ),
        outcome: observations.every(
          ({ after }) => (after as { activeIsCode: boolean }).activeIsCode,
        )
          ? "GREEN"
          : "RED",
      },
      null,
      2,
    ),
  );
  expect(hashesAfter).toEqual(hashesBefore);
  expect(browserLogs.filter((entry) => entry.startsWith("[pageerror]"))).toEqual([]);
  for (const observation of observations) {
    expect(observation.after, `${observation.theme} Code retains focus`).toMatchObject({
      activeIsCode: true,
      codeNodeReplaced: false,
    });
  }
});
