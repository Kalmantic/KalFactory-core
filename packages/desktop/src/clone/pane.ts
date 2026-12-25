import { BrowserWindow, WebContentsView, session, type WebContents } from "electron";
import log from "electron-log/main";

import { CHROME_SEC_CH_UA, CHROME_SEC_CH_UA_PLATFORM, CHROME_USER_AGENT } from "./identity.js";

const PARTITION = "persist:kalfactory-clone";

interface PaneTab {
  id: string;
  title: string;
  url: string;
  view: WebContentsView;
}

interface PaneBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const tabs: PaneTab[] = [];
let activeId: string | null = null;
let host: BrowserWindow | null = null;
let bounds: PaneBounds = { x: 0, y: 0, width: 0, height: 0 };
let prepared = false;
let nextTab = 1;

function prepare(): void {
  if (prepared) return;
  prepared = true;
  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(CHROME_USER_AGENT);
  ses.webRequest.onBeforeSendHeaders({ urls: ["<all_urls>"] }, (details, callback) => {
    callback({
      requestHeaders: {
        ...details.requestHeaders,
        "User-Agent": CHROME_USER_AGENT,
        "Sec-CH-UA": CHROME_SEC_CH_UA,
        "Sec-CH-UA-Mobile": "?0",
        "Sec-CH-UA-Platform": CHROME_SEC_CH_UA_PLATFORM,
      },
    });
  });
}

function windowForPane(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) return focused;
  return BrowserWindow.getAllWindows().find((win) => !win.isDestroyed()) ?? null;
}

function activeTab(): PaneTab | null {
  return tabs.find((tab) => tab.id === activeId) ?? tabs[0] ?? null;
}

function layout(): void {
  if (!host || host.isDestroyed()) return;
  for (const tab of tabs) {
    const visible = tab.id === activeId && bounds.width > 0 && bounds.height > 0;
    tab.view.setVisible(visible);
    if (visible) tab.view.setBounds(bounds);
  }
}

function watch(tab: PaneTab): void {
  const contents = tab.view.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    void openTab(url);
    return { action: "deny" };
  });
  contents.on("page-title-updated", (_event, title) => {
    tab.title = title || tab.url;
  });
  contents.on("did-navigate", (_event, url) => {
    tab.url = url;
  });
  contents.on("did-navigate-in-page", (_event, url) => {
    tab.url = url;
  });
  contents.on("destroyed", () => {
    log.warn("[clone-pane] tab destroyed", tab.id);
  });
  contents.on("render-process-gone", (_event, details) => {
    log.error("[clone-pane] renderer gone", details.reason);
  });
}

async function openTab(url: string): Promise<PaneTab> {
  prepare();
  const win = windowForPane();
  if (!win) {
    log.error("[clone-pane] no main window to attach the browser");
    throw new Error("The browser could not open. Close and reopen KalFactory R Edition.");
  }
  host = win;
  const view = new WebContentsView({
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  const tab: PaneTab = { id: `tab-${nextTab}`, title: url, url, view };
  nextTab += 1;
  tabs.push(tab);
  activeId = tab.id;
  try {
    win.contentView.addChildView(view);
  } catch (error) {
    log.error("[clone-pane] could not add the view to the window", error);
    throw new Error("The browser could not attach. Use Open in Chrome, then continue.", {
      cause: error,
    });
  }
  watch(tab);
  layout();
  if (bounds.width === 0 || bounds.height === 0) {
    log.warn("[clone-pane] attached with empty bounds; waiting for the pane size");
  }
  await view.webContents.loadURL(url);
  tab.url = view.webContents.getURL() || url;
  tab.title = view.webContents.getTitle() || tab.url;
  return tab;
}

export function paneSnapshot(): {
  attached: boolean;
  tabs: { id: string; title: string; url: string }[];
  activeId: string | null;
  url: string;
} {
  const current = activeTab();
  return {
    attached: Boolean(host && !host.isDestroyed() && tabs.length > 0),
    tabs: tabs.map((tab) => ({ id: tab.id, title: tab.title, url: tab.url })),
    activeId,
    url: current?.url ?? "",
  };
}

export async function showPane(url: string): Promise<ReturnType<typeof paneSnapshot>> {
  const existing = tabs.find((tab) => tab.url === url || tab.url.startsWith(url));
  if (existing) {
    activeId = existing.id;
    layout();
    return paneSnapshot();
  }
  if (tabs.length === 0) await openTab(url);
  else {
    const current = activeTab();
    if (current) {
      await current.view.webContents.loadURL(url);
      current.url = url;
    }
  }
  return paneSnapshot();
}

export function setPaneBounds(next: PaneBounds): ReturnType<typeof paneSnapshot> {
  bounds = {
    x: Math.round(next.x),
    y: Math.round(next.y),
    width: Math.round(next.width),
    height: Math.round(next.height),
  };
  if (bounds.width === 0 || bounds.height === 0) {
    log.warn("[clone-pane] pane bounds are empty", bounds);
  }
  layout();
  return paneSnapshot();
}

export function selectPaneTab(id: string): ReturnType<typeof paneSnapshot> {
  if (tabs.some((tab) => tab.id === id)) activeId = id;
  layout();
  return paneSnapshot();
}

export function paneBack(): ReturnType<typeof paneSnapshot> {
  const contents = activeTab()?.view.webContents;
  if (contents?.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
  return paneSnapshot();
}

export function paneReload(): ReturnType<typeof paneSnapshot> {
  activeTab()?.view.webContents.reload();
  return paneSnapshot();
}

export function popOutPane(): void {
  const current = activeTab();
  if (!current) return;
  const popup = new BrowserWindow({
    width: 1100,
    height: 800,
    autoHideMenuBar: true,
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  void popup.loadURL(current.url);
}

export async function readPanePage(): Promise<{ title: string; text: string; url: string }> {
  const contents: WebContents | undefined = activeTab()?.view.webContents;
  if (!contents || contents.isDestroyed()) return { title: "", text: "", url: "" };
  const raw: unknown = await contents.executeJavaScript(
    "({ title: document.title || '', text: (document.body && document.body.innerText || '').slice(0, 4000) })",
  );
  const record = raw && typeof raw === "object" ? (raw as { title?: unknown; text?: unknown }) : {};
  return {
    title: typeof record.title === "string" ? record.title : "",
    text: typeof record.text === "string" ? record.text : "",
    url: contents.getURL(),
  };
}

export function hidePane(): void {
  if (host && !host.isDestroyed()) {
    for (const tab of tabs) {
      try {
        host.contentView.removeChildView(tab.view);
      } catch (error) {
        log.warn("[clone-pane] could not remove a view", error);
      }
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    }
  }
  tabs.length = 0;
  activeId = null;
}
