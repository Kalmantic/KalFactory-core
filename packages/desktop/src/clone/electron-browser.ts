import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BrowserWindow, session, screen } from "electron";

import { getDesktopDistribution } from "../distribution.js";
import { humanReasonFrom, looksLoggedIn } from "./human.js";
import {
  CHROME_SEC_CH_UA,
  CHROME_SEC_CH_UA_PLATFORM,
  CHROME_USER_AGENT,
  CLONE_PRELOAD_SOURCE,
} from "./identity.js";
import type { ObservedPage, SignupIdentity, SiteBrowser } from "./model.js";

interface DomSnapshot {
  title: string;
  headings: string[];
  buttons: string[];
  text: string;
  hasPassword: boolean;
  links: string[];
}

const PARTITION = "persist:kalfactory-clone";
const prepared = new Set<string>();
const mainStatus = new Map<string, number | null>();

function preloadPath(): string {
  const file = path.join(tmpdir(), "kalfactory-clone-preload.cjs");
  writeFileSync(file, CLONE_PRELOAD_SOURCE);
  return file;
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function readDom(value: unknown): DomSnapshot | null {
  if (!value || typeof value !== "object") return null;
  if (!("title" in value) || typeof value.title !== "string") return null;
  if (!("text" in value) || typeof value.text !== "string") return null;
  if (!("hasPassword" in value) || typeof value.hasPassword !== "boolean") return null;
  return {
    title: value.title,
    text: value.text,
    hasPassword: value.hasPassword,
    headings: strings("headings" in value ? value.headings : []),
    buttons: strings("buttons" in value ? value.buttons : []),
    links: strings("links" in value ? value.links : []),
  };
}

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

function prepareSession(partition: string): void {
  if (prepared.has(partition)) return;
  prepared.add(partition);
  const ses = session.fromPartition(partition);
  ses.setUserAgent(CHROME_USER_AGENT);
  ses.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
    const headers: Record<string, string> = {
      ...details.requestHeaders,
      "User-Agent": CHROME_USER_AGENT,
    };
    headers["Sec-CH-UA"] = CHROME_SEC_CH_UA;
    headers["Sec-CH-UA-Mobile"] = "?0";
    headers["Sec-CH-UA-Platform"] = CHROME_SEC_CH_UA_PLATFORM;
    callback({ requestHeaders: headers });
  });
  ses.webRequest.onCompleted({ urls: ["<all_urls>"] }, (details) => {
    if (details.resourceType === "mainFrame") mainStatus.set(partition, details.statusCode);
  });
}

async function observe(win: BrowserWindow, url: string, partition: string): Promise<ObservedPage> {
  const raw: unknown = await win.webContents.executeJavaScript(READ_DOM);
  const dom = readDom(raw) ?? {
    title: "",
    headings: [],
    buttons: [],
    text: "",
    hasPassword: false,
    links: [],
  };
  const image = await win.webContents.capturePage();
  return {
    url,
    title: dom.title,
    headings: dom.headings,
    buttons: dom.buttons,
    text: dom.text,
    loggedIn: looksLoggedIn(dom.text, dom.hasPassword),
    hasPassword: dom.hasPassword,
    humanReason: humanReasonFrom(dom.text),
    status: mainStatus.get(partition) ?? null,
    screenshot: image.toPNG(),
  };
}

function placeWindow(): { x: number; y: number; width: number; height: number } {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1100, Math.max(800, area.width - 80));
  const height = Math.min(820, Math.max(640, area.height - 80));
  return {
    width,
    height,
    x: area.x + Math.max(24, area.width - width - 24),
    y: area.y + 36,
  };
}

/**
 * One persistent profile for every clone, so a check the person finishes
 * is still there on the next continue. The window title stays the product name.
 */
export async function launchElectronSite(
  _sessionId: string,
  _headless: boolean,
): Promise<SiteBrowser> {
  prepareSession(PARTITION);
  const title = `${getDesktopDistribution().productName} browser`;
  // The person sees the in-app panel. This window only drives the same session.
  let win = new BrowserWindow({
    title,
    show: false,
    ...placeWindow(),
    autoHideMenuBar: true,
    webPreferences: {
      partition: PARTITION,
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.on("page-title-updated", (event) => {
    event.preventDefault();
  });
  win.setTitle(title);

  function live(): BrowserWindow {
    if (!win.isDestroyed()) return win;
    win = new BrowserWindow({
      title,
      show: false,
      ...placeWindow(),
      autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION,
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    return win;
  }

  async function visit(url: string): Promise<ObservedPage> {
    const current = live();
    if (current.webContents.isDestroyed()) {
      throw new Error("The browser closed. Reopen it, then continue.");
    }
    mainStatus.set(PARTITION, null);
    await current.loadURL(url);
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (current.isDestroyed()) {
      throw new Error("The browser closed. Reopen it, then continue.");
    }
    current.setTitle(title);
    return observe(current, current.webContents.getURL() || url, PARTITION);
  }

  return {
    open: (url) => visit(url),
    async captureLinked(from) {
      const origin = new URL(from.url).origin;
      const extra: ObservedPage[] = [];
      const current = live();
      const raw: unknown = await current.webContents.executeJavaScript(READ_DOM);
      const dom = readDom(raw);
      for (const link of dom?.links ?? []) {
        if (extra.length >= 2) break;
        if (!link.startsWith(origin) || link === from.url) continue;
        extra.push(await visit(link));
      }
      await visit(from.url);
      return extra;
    },
    async trySignup(identity: SignupIdentity) {
      const script = `(() => {
        const email = document.querySelector("input[type=email], input[name=email], input[name*=mail i]");
        const password = document.querySelector("input[type=password]");
        const button = document.querySelector("button[type=submit], button, input[type=submit]");
        if (email) email.value = ${JSON.stringify(identity.email)};
        if (password) password.value = ${JSON.stringify(identity.password)};
        if (email && button) button.click();
        return Boolean(email);
      })()`;
      const current = live();
      await current.webContents.executeJavaScript(script);
      await new Promise((resolve) => setTimeout(resolve, 400));
      return observe(current, current.webContents.getURL(), PARTITION);
    },
    async screenshot(url) {
      const page = await visit(url);
      return page.screenshot;
    },
    async close() {
      if (!win.isDestroyed()) win.destroy();
    },
  };
}
