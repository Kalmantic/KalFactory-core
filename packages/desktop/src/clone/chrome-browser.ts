import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

import { humanReasonFrom, looksLoggedIn } from "./human.js";
import type { ObservedPage, SiteBrowser } from "./model.js";

const READ_DOM = `(() => {
  const textOf = (node) => (node.innerText || node.textContent || "").trim();
  const headings = [...document.querySelectorAll("h1,h2,h3")].map(textOf).filter(Boolean).slice(0, 8);
  const buttons = [...document.querySelectorAll("button,input[type=submit],a")].map(textOf).filter(Boolean).slice(0, 24);
  const links = [...document.querySelectorAll("a[href]")].map((node) => node.href).slice(0, 6);
  return {
    title: document.title || "",
    headings,
    buttons,
    text: (document.body && document.body.innerText || "").slice(0, 4000),
    hasPassword: Boolean(document.querySelector("input[type=password]")),
    links,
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
      const { port } = address;
      server.close(() => resolve(port));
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

/**
 * Drives the installed Google Chrome with a KalFactory-only profile.
 * Returns null when Chrome is not installed. The window is visible.
 */
export async function launchChromeSite(
  _sessionId: string,
  root: string,
): Promise<SiteBrowser | null> {
  const binary = chromeBinary();
  if (!binary) return null;
  const profile = path.join(root, "chrome-profile");
  const port = await freePort();
  const child: ChildProcess = spawn(
    binary,
    [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      "--remote-allow-origins=*",
      "--no-first-run",
      "--no-default-browser-check",
      "--new-window",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  await waitForChrome(port);
  const list = (await fetch(`http://127.0.0.1:${port}/json/list`).then((response) =>
    response.json(),
  )) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
  const page = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
  if (!page?.webSocketDebuggerUrl) throw new Error("Google Chrome did not open a page.");
  const cdp = await connect(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  async function readPage(url: string): Promise<ObservedPage> {
    const evaluated = await cdp.send("Runtime.evaluate", {
      expression: READ_DOM,
      returnByValue: true,
    });
    const dom = asRecord(evaluated.result?.value);
    const text = typeof dom?.text === "string" ? dom.text : "";
    const hasPassword = dom?.hasPassword === true;
    const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
    return {
      url,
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

  let currentUrl = "about:blank";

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
    currentUrl = url;
    return readPage(url);
  }

  return {
    open: (url) => visit(url),
    async captureLinked(from) {
      const origin = new URL(from.url).origin;
      const evaluated = await cdp.send("Runtime.evaluate", {
        expression: `[...document.querySelectorAll("a[href]")].map((node) => node.href).slice(0, 6)`,
        returnByValue: true,
      });
      const extra: ObservedPage[] = [];
      for (const link of strings(evaluated.result?.value)) {
        if (extra.length >= 2) break;
        if (!link.startsWith(origin) || link === from.url) continue;
        extra.push(await visit(link));
      }
      await visit(from.url);
      return extra;
    },
    async trySignup(identity) {
      const expression = `(() => {
        const email = document.querySelector("input[type=email], input[name=email], input[name*=mail i]");
        const password = document.querySelector("input[type=password]");
        const button = document.querySelector("button[type=submit], button, input[type=submit]");
        if (email) email.value = ${JSON.stringify(identity.email)};
        if (password) password.value = ${JSON.stringify(identity.password)};
        if (email && button) button.click();
        return location.href;
      })()`;
      await cdp.send("Runtime.evaluate", { expression, returnByValue: true });
      await new Promise((resolve) => setTimeout(resolve, 500));
      const href = await cdp.send("Runtime.evaluate", {
        expression: "location.href",
        returnByValue: true,
      });
      const url = typeof href.result?.value === "string" ? href.result.value : currentUrl;
      return readPage(url);
    },
    async screenshot(url) {
      const seen = await visit(url);
      return seen.screenshot;
    },
    async close() {
      cdp.close();
      child.kill();
    },
  };
}
