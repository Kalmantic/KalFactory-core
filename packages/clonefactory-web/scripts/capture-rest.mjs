import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = "http://127.0.0.1:8787";
const OUT = "/opt/cursor/artifacts/clonefactory";
const TOKEN = process.env.CF_TOKEN;
const RUN_ID = process.env.CF_RUN_ID;
const runFile = path.join(
  process.env.HOME,
  "KalFactory/clonefactory/front/jobs",
  RUN_ID,
  "run.json",
);

mkdirSync(OUT, { recursive: true });

function setScreen(screen) {
  const run = JSON.parse(readFileSync(runFile, "utf8"));
  run.screen = screen;
  run.requestSaved = screen === "thanks";
  writeFileSync(runFile, `${JSON.stringify(run, null, 2)}\n`);
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-gpu"],
});

for (const theme of ["light", "dark"]) {
  setScreen("estimate");
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${BASE}/?theme=${theme}`);
  await page.evaluate((token) => localStorage.setItem("cf-token", token), TOKEN);
  await page.goto(`${BASE}/?theme=${theme}`);
  await page.waitForSelector("text=Estimate");
  await shot(page, `20-estimate-${theme}`);
  await page.getByRole("heading", { name: "Unknown" }).scrollIntoViewIfNeeded();
  await shot(page, `21-unknowns-${theme}`);
  setScreen("plan");
  await page.goto(`${BASE}/?theme=${theme}`);
  await page.waitForSelector("text=How we'd do this for real");
  await shot(page, `22-plan-${theme}`);
  await page.locator("#cta").scrollIntoViewIfNeeded();
  await shot(page, `23-cta-${theme}`);
  setScreen("thanks");
  await page.goto(`${BASE}/?theme=${theme}`);
  await page.waitForSelector("text=Thank you");
  await shot(page, `24-thanks-${theme}`);
  await page.close();
}

await browser.close();
