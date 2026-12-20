import { mkdirSync, copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = "http://127.0.0.1:8787";
const OUT = "/opt/cursor/artifacts/clonefactory";
const TOKEN = process.env.CF_TOKEN;
const RUN_ID = process.env.CF_RUN_ID;

mkdirSync(OUT, { recursive: true });

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

async function withTheme(browser, theme, work) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${BASE}/?fresh=1&theme=${theme}`);
  await work(page, theme);
  await page.close();
}

async function fill(page, values) {
  await page.fill("#url", values.url ?? "");
  await page.fill("#note", values.note ?? "");
  await page.fill("#companySite", values.companySite ?? "");
  await page.fill("#email", values.email ?? "");
}

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-gpu"],
});

for (const theme of ["light", "dark"]) {
  await withTheme(browser, theme, async (page) => {
    await shot(page, `01-input-empty-${theme}`);
    await fill(page, {
      url: "https://mtrajan.com/naval-for-kids",
      note: "their onboarding flow",
      companySite: "mtrajan.com",
      email: "demo@mtrajan.com",
    });
    await shot(page, `02-input-filled-${theme}`);
    await fill(page, {
      url: "https://mtrajan.com/naval-for-kids",
      note: "",
      companySite: "mtrajan.com",
      email: "demo@gmail.com",
    });
    await page.click("button.primary");
    await page.waitForSelector("text=Personal mailboxes like Gmail");
    await shot(page, `03-validation-free-mail-${theme}`);
    await fill(page, {
      url: "https://mtrajan.com/naval-for-kids",
      note: "",
      companySite: "mtrajan.com",
      email: "demo@other.com",
    });
    await page.click("button.primary");
    await page.waitForSelector("text=Use a work email on the same domain");
    await shot(page, `04-validation-mismatch-${theme}`);
  });
}

if (process.env.CF_LIMIT === "1") {
  for (const theme of ["light", "dark"]) {
    await withTheme(browser, theme, async (page) => {
      await fill(page, {
        url: "https://mtrajan.com/naval-for-kids",
        note: "their onboarding flow",
        companySite: "mtrajan.com",
        email: "demo@mtrajan.com",
      });
      await page.click("button.primary");
      await page.waitForSelector("text=The factory is paused");
      await shot(page, `05-limit-${theme}`);
    });
  }
}

if (TOKEN) {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`${BASE}/?theme=${theme}`);
    await page.evaluate((token) => localStorage.setItem("cf-token", token), TOKEN);
    await page.goto(`${BASE}/?theme=${theme}`);
    await page.waitForSelector("text=Estimate");
    await shot(page, `20-estimate-${theme}`);
    await page.getByRole("heading", { name: "Unknown" }).scrollIntoViewIfNeeded();
    await shot(page, `21-unknowns-${theme}`);
    await page.click("#next");
    await page.waitForSelector("text=How we'd do this for real");
    await shot(page, `22-plan-${theme}`);
    await page.locator("#cta").scrollIntoViewIfNeeded();
    await shot(page, `23-cta-${theme}`);
    await page.click("#cta");
    await page.waitForSelector("text=Thank you");
    await shot(page, `24-thanks-${theme}`);
    await page.close();
  }
}

await browser.close();

if (RUN_ID) {
  const runDir = path.join(process.env.HOME, "KalFactory/clonefactory/runs", RUN_ID);
  for (const name of ["sample-estimate.md", "sample-estimate.json"]) {
    const src = path.join(runDir, name);
    if (existsSync(src)) copyFileSync(src, path.join(OUT, name));
  }
}
