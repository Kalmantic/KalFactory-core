import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = "http://127.0.0.1:8787";
const OUT = "/opt/cursor/artifacts/clonefactory";

mkdirSync(OUT, { recursive: true });

const started = await fetch(`${BASE}/api/start`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    url: "https://mtrajan.com/naval-for-kids",
    note: "",
    companySite: "mtrajan.com",
    email: "demo@mtrajan.com",
  }),
}).then((response) => response.json());

if (!started.ok) {
  console.error(started);
  process.exit(1);
}

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-gpu"],
});

for (const theme of ["light", "dark"]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${BASE}/?theme=${theme}`);
  await page.evaluate((token) => localStorage.setItem("cf-token", token), started.token);
  await page.goto(`${BASE}/?theme=${theme}`);
  await page.waitForSelector("text=The factory is busy");
  await page.screenshot({
    path: path.join(OUT, `06-busy-${theme}.png`),
    fullPage: true,
  });
  await page.close();
}

await browser.close();
