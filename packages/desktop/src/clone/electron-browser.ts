import { BrowserWindow } from "electron";

import { humanReasonFrom, looksLoggedIn } from "./human.js";
import type { ObservedPage, SignupIdentity, SiteBrowser } from "./model.js";

interface DomSnapshot {
  title: string;
  headings: string[];
  buttons: string[];
  text: string;
  hasPassword: boolean;
  links: string[];
}

function readDom(value: unknown): DomSnapshot | null {
  if (!value || typeof value !== "object") return null;
  if (!("title" in value) || typeof value.title !== "string") return null;
  if (!("text" in value) || typeof value.text !== "string") return null;
  if (!("hasPassword" in value) || typeof value.hasPassword !== "boolean") return null;
  if (!("headings" in value) || !Array.isArray(value.headings)) return null;
  if (!("buttons" in value) || !Array.isArray(value.buttons)) return null;
  if (!("links" in value) || !Array.isArray(value.links)) return null;
  const headings = value.headings.filter((item): item is string => typeof item === "string");
  const buttons = value.buttons.filter((item): item is string => typeof item === "string");
  const links = value.links.filter((item): item is string => typeof item === "string");
  return {
    title: value.title,
    text: value.text,
    hasPassword: value.hasPassword,
    headings,
    buttons,
    links,
  };
}

const READ_DOM = `(() => {
  const textOf = (node) => (node.innerText || node.textContent || "").trim();
  const headings = [...document.querySelectorAll("h1,h2,h3")].map(textOf).filter(Boolean).slice(0, 8);
  const buttons = [...document.querySelectorAll("button,input[type=submit],a")].map(textOf).filter(Boolean).slice(0, 8);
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

async function observe(win: BrowserWindow, url: string): Promise<ObservedPage> {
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
  const loggedIn = looksLoggedIn(dom.text, dom.hasPassword);
  return {
    url,
    title: dom.title,
    headings: dom.headings,
    buttons: dom.buttons,
    text: dom.text,
    loggedIn,
    hasPassword: dom.hasPassword,
    humanReason: humanReasonFrom(dom.text),
    screenshot: image.toPNG(),
  };
}

/**
 * The window stays up while a person finishes a captcha or a code.
 * The partition keeps that login when the line continues.
 */
export async function launchElectronSite(
  sessionId: string,
  headless: boolean,
): Promise<SiteBrowser> {
  const win = new BrowserWindow({
    show: !headless,
    width: 1100,
    height: 800,
    webPreferences: { partition: `persist:clone-${sessionId}` },
  });
  let last: ObservedPage | null = null;

  async function visit(url: string): Promise<ObservedPage> {
    await win.loadURL(url);
    last = await observe(win, url);
    return last;
  }

  return {
    open: (url) => visit(url),
    async captureLinked(from) {
      const origin = new URL(from.url).origin;
      const extra: ObservedPage[] = [];
      const raw: unknown = await win.webContents.executeJavaScript(READ_DOM);
      const dom = readDom(raw);
      for (const link of dom?.links ?? []) {
        if (extra.length >= 2) break;
        if (!link.startsWith(origin) || link === from.url) continue;
        extra.push(await visit(link));
      }
      if (last) await visit(from.url);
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
      await win.webContents.executeJavaScript(script);
      await new Promise((resolve) => setTimeout(resolve, 400));
      return observe(win, win.webContents.getURL());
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
