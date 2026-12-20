import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

import { OUT } from "./capture-dir.mjs";

const BASE = "http://127.0.0.1:8787";
const TOKEN = process.env.CF_TOKEN;
const STAGES = [
  "Researcher",
  "Interviewer",
  "PM",
  "Designer",
  "Architect",
  "Frontend",
  "Backend",
  "Tester",
  "Verifier",
];

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-gpu"],
});

const pages = {};
for (const theme of ["light", "dark"]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${BASE}/?theme=${theme}`);
  await page.evaluate((token) => localStorage.setItem("cf-token", token), TOKEN);
  await page.goto(`${BASE}/?theme=${theme}`);
  pages[theme] = page;
}

const seen = new Set();
const deadline = Date.now() + 600000;
while (seen.size < STAGES.length && Date.now() < deadline) {
  const run = await fetch(`${BASE}/api/run/${TOKEN}`).then((response) => response.json());
  const active = (run.members || []).find((member) => member.active);
  if (active && !seen.has(active.role)) {
    seen.add(active.role);
    const index = String(STAGES.indexOf(active.role) + 10).padStart(2, "0");
    for (const theme of ["light", "dark"]) {
      await pages[theme].goto(`${BASE}/?theme=${theme}`);
      await pages[theme].waitForSelector("text=The team is working", { timeout: 10000 });
      await pages[theme].waitForSelector("#pages-picked", { timeout: 10000 });
      await pages[theme].waitForFunction(() => {
        const img = document.querySelector(".compare img");
        return Boolean(img && img.complete && img.naturalWidth > 0);
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      await pages[theme].screenshot({
        path: path.join(OUT, `${index}-build-${active.role.toLowerCase()}-${theme}.png`),
        fullPage: true,
      });
    }
  }
  if (run.status === "passed" || run.status === "failed") break;
  await new Promise((resolve) => setTimeout(resolve, 400));
}

await browser.close();
if (seen.size < STAGES.length) {
  console.error(
    "Missing stages",
    STAGES.filter((stage) => !seen.has(stage)),
  );
  process.exit(1);
}
console.log("Captured", [...seen].join(", "));
