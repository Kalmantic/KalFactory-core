import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

import type { ObservedPage, SiteBrowser } from "../clone/model.js";
import { CHROME_USER_AGENT, humanReasonFrom, looksLoggedIn } from "./desktop.js";
import { CAPTURE_VISUAL, type VisualCapture } from "./visual.js";

const READ_DOM = `(() => {
  const textOf = (node) => (node.innerText || node.textContent || "").trim();
  const headings = [...document.querySelectorAll("h1,h2,h3")].map(textOf).filter(Boolean).slice(0, 8);
  const buttons = [...document.querySelectorAll("button,input[type=submit],a")].map(textOf).filter(Boolean).slice(0, 8);
  const links = [...document.querySelectorAll("a[href]")].map((node) => node.href).slice(0, 20);
  const iframes = [...document.querySelectorAll("iframe[src]")].map((node) => node.src).slice(0, 4);
  return {
    title: document.title || "",
    headings,
    buttons,
    text: (document.body && document.body.innerText || "").slice(0, 4000),
    hasPassword: Boolean(document.querySelector("input[type=password]")),
    links,
    iframes,
  };
})()`;

function chromeCandidates(): string[] {
  if (process.platform === "darwin") {
    return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  }
  if (process.platform === "win32") {
    return [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ];
  }
  return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"];
}

function chromeBinary(): string | null {
  return chromeCandidates().find((candidate) => existsSync(candidate)) ?? null;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Chrome debugging port was not assigned."));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForChrome(port: number): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {
      // Chrome is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Google Chrome did not open a debugging port.");
}

interface CdpResult {
  result?: { value?: unknown };
  data?: string;
}

function connect(url: string): Promise<{
  send: (method: string, params?: object) => Promise<CdpResult>;
  close: () => void;
}> {
  const ws = new WebSocket(url);
  const pending = new Map<
    number,
    { resolve: (value: CdpResult) => void; reject: (error: Error) => void }
  >();
  let next = 0;
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => {
      resolve({
        close: () => ws.close(),
        send: (method, params = {}) => {
          const id = ++next;
          return new Promise((done, fail) => {
            pending.set(id, { resolve: done, reject: fail });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
      });
    });
    ws.addEventListener("error", () => reject(new Error("Could not connect to Google Chrome.")));
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: CdpResult;
        error?: { message?: string };
      };
      if (typeof message.id !== "number") return;
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error)
        waiter.reject(new Error(message.error.message ?? "Chrome command failed."));
      else waiter.resolve(message.result ?? {});
    });
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export interface PublicBrowser extends SiteBrowser {
  links(): Promise<string[]>;
  iframes(): Promise<string[]>;
  visual(): Promise<VisualCapture>;
}

function asText(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function count(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

function readVisual(value: Record<string, unknown> | null): VisualCapture {
  const features = asRecord(value?.features);
  return {
    html: asText(value?.html, ""),
    css: asText(value?.css, ""),
    sheetHrefs: strings(value?.sheetHrefs),
    images: strings(value?.images),
    features: {
      nav: features?.nav === true,
      email: features?.email === true,
      images: count(features?.images),
      links: count(features?.links),
      iframes: strings(features?.iframes),
    },
    bg: asText(value?.bg, "#fff"),
    color: asText(value?.color, "#111"),
    font: asText(value?.font, "sans-serif"),
  };
}

export const CAPTURE_WIDTH = 1280;
export const CAPTURE_HEIGHT = 900;

function killChrome(child: ChildProcess): void {
  if (!child.pid) return;
  // Chrome forks helpers. Kill the whole group so a failed run does not leave them.
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch {
      // The group may already be gone.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Chrome already exited.
  }
}

/** Headless Chrome that only opens public pages. It never types or submits. */
export async function launchPublicChrome(profile: string): Promise<PublicBrowser> {
  const binary = chromeBinary();
  if (!binary) throw new Error("Google Chrome is needed to open the public page.");
  const port = await freePort();
  const child: ChildProcess = spawn(
    binary,
    [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      "--remote-allow-origins=*",
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--no-sandbox",
      `--window-size=${CAPTURE_WIDTH},${CAPTURE_HEIGHT}`,
      `--user-agent=${CHROME_USER_AGENT}`,
      "about:blank",
    ],
    { stdio: "ignore", detached: process.platform !== "win32" },
  );
  try {
    await waitForChrome(port);
  } catch (error) {
    killChrome(child);
    throw error;
  }
  let cdp: Awaited<ReturnType<typeof connect>>;
  try {
    const list = (await fetch(`http://127.0.0.1:${port}/json/list`).then((response) =>
      response.json(),
    )) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
    const page = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
    if (!page?.webSocketDebuggerUrl) throw new Error("Google Chrome did not open a page.");
    cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: CAPTURE_WIDTH,
      height: CAPTURE_HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    });
  } catch (error) {
    killChrome(child);
    throw error;
  }

  async function readPage(url: string): Promise<ObservedPage> {
    const evaluated = await cdp.send("Runtime.evaluate", {
      expression: READ_DOM,
      returnByValue: true,
    });
    const dom = asRecord(evaluated.result?.value);
    const text = typeof dom?.text === "string" ? dom.text : "";
    const hasPassword = dom?.hasPassword === true;
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
    const href = await cdp.send("Runtime.evaluate", {
      expression: "location.href",
      returnByValue: true,
    });
    const landed = typeof href.result?.value === "string" ? href.result.value : url;
    return {
      url: landed,
      title: typeof dom?.title === "string" ? dom.title : "",
      headings: strings(dom?.headings),
      buttons: strings(dom?.buttons),
      text,
      loggedIn: looksLoggedIn(text, hasPassword),
      hasPassword,
      humanReason: humanReasonFrom(text),
      status: null,
      screenshot: shot.data ? Buffer.from(shot.data, "base64") : null,
    };
  }

  async function visit(url: string): Promise<ObservedPage> {
    await cdp.send("Page.navigate", { url });
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const state = await cdp.send("Runtime.evaluate", {
        expression: "document.readyState",
        returnByValue: true,
      });
      if (state.result?.value === "complete") break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    return readPage(url);
  }

  return {
    open: (url) => visit(url),
    async captureLinked() {
      return [];
    },
    async trySignup() {
      throw new Error("CloneFactory never signs in and never submits a form.");
    },
    async screenshot(url) {
      const seen = await visit(url);
      return seen.screenshot;
    },
    async links() {
      const evaluated = await cdp.send("Runtime.evaluate", {
        expression: READ_DOM,
        returnByValue: true,
      });
      return strings(asRecord(evaluated.result?.value)?.links);
    },
    async iframes() {
      const evaluated = await cdp.send("Runtime.evaluate", {
        expression: READ_DOM,
        returnByValue: true,
      });
      return strings(asRecord(evaluated.result?.value)?.iframes);
    },
    async visual() {
      const evaluated = await cdp.send("Runtime.evaluate", {
        expression: CAPTURE_VISUAL,
        returnByValue: true,
      });
      return readVisual(asRecord(evaluated.result?.value));
    },
    async close() {
      try {
        cdp.close();
      } catch {
        // The debugging socket may already be closed.
      }
      killChrome(child);
    },
  };
}

export function chromeProfile(root: string): string {
  return path.join(root, "chrome-profile");
}
