import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { BrowserKeyboardPolicy } from "./features/browser-keyboard/index.js";

// This preload runs in Electron's sandbox and is tsc-compiled (not bundled), so it MUST
// NOT emit any runtime module load other than "electron" — a require() of a local or
// third-party module throws and aborts the preload before exposeInMainWorld runs, leaving
// window.openkalsDesktop undefined (the 0.1.108 regression, #2103). Keep this literal in sync
// with OPENKALS_BROWSER_PROFILE_PARTITION in features/browser-profile.ts and
// OPENFACTORY_SSO_DISABLED_SWITCH in account/desktop-account-required.ts;
// preload-sandbox.test.ts guards both the no-local-import rule and this drift. Type-only imports are fine (erased at emit).
const OPENKALS_BROWSER_PROFILE_PARTITION = "persist:openkals-browser";

type EventHandler = (payload: unknown) => void;

interface AttachedBrowserRegistration {
  browserId: string;
  workspaceId: string;
  webContentsId: number;
}

contextBridge.exposeInMainWorld("openkalsDesktop", {
  platform: process.platform,
  accountRequired: !process.argv.includes("--openfactory-sso-disabled"),
  invoke: (command: string, args?: Record<string, unknown>) =>
    ipcRenderer.invoke("openkals:invoke", command, args),
  getPendingOpenProject: () =>
    ipcRenderer.invoke("openkals:get-pending-open-project") as Promise<string | null>,
  agentNavigation: {
    ready: () =>
      ipcRenderer.invoke("openkals:agent-navigation:ready") as Promise<{
        serverId: string;
        agentId: string;
      } | null>,
  },
  events: {
    on: (event: string, handler: EventHandler): Promise<() => void> => {
      const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
        handler(payload);
      };
      ipcRenderer.on(`openkals:event:${event}`, listener);
      return Promise.resolve(() => {
        ipcRenderer.removeListener(`openkals:event:${event}`, listener);
      });
    },
  },
  window: {
    openNew: (options?: { pendingOpenProjectPath?: string | null }) =>
      ipcRenderer.invoke("openkals:window:openNew", options),
    getCurrentWindow: () => ({
      toggleMaximize: () => ipcRenderer.invoke("openkals:window:toggleMaximize"),
      setFullscreen: (fullscreen: boolean) =>
        ipcRenderer.invoke("openkals:window:setFullscreen", fullscreen),
      isFullscreen: () => ipcRenderer.invoke("openkals:window:isFullscreen"),
      updateWindowControls: (update: {
        height?: number;
        backgroundColor?: string;
        foregroundColor?: string;
        trafficLightOffsetY?: number;
      }) => ipcRenderer.invoke("openkals:window:updateWindowControls", update),
      onResized: (handler: EventHandler): (() => void) => {
        const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
          handler(payload);
        };
        ipcRenderer.on("openkals:window:resized", listener);
        return () => {
          ipcRenderer.removeListener("openkals:window:resized", listener);
        };
      },
      setBadgeCount: (count?: number) => ipcRenderer.invoke("openkals:window:setBadgeCount", count),
    }),
  },
  dialog: {
    ask: (message: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke("openkals:dialog:ask", message, options),
    askWithCheckbox: (message: string, options: Record<string, unknown>) =>
      ipcRenderer.invoke("openkals:dialog:askWithCheckbox", message, options),
    open: (options?: Record<string, unknown>) =>
      ipcRenderer.invoke("openkals:dialog:open", options),
  },
  notification: {
    isSupported: () => ipcRenderer.invoke("openkals:notification:isSupported"),
    sendNotification: (payload: { title: string; body?: string; data?: Record<string, unknown> }) =>
      ipcRenderer.invoke("openkals:notification:send", payload),
  },
  opener: {
    openUrl: (url: string) => ipcRenderer.invoke("openkals:opener:openUrl", url),
  },
  editor: {
    listTargets: () => ipcRenderer.invoke("openkals:editor:listTargets"),
    openTarget: (input: {
      editorId: string;
      workspacePath: string;
      filePath?: string;
      line?: number;
      column?: number;
    }) => ipcRenderer.invoke("openkals:editor:openTarget", input),
  },
  webUtils: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
  },
  menu: {
    showContextMenu: (input?: Record<string, unknown>) =>
      ipcRenderer.invoke("openkals:menu:showContextMenu", input),
    setCapturingShortcut: (capturing: boolean) =>
      ipcRenderer.invoke("openkals:menu:set-capturing-shortcut", capturing),
  },
  browser: {
    setShortcutPolicy: (input: BrowserKeyboardPolicy) =>
      ipcRenderer.invoke("openkals:browser:set-shortcut-policy", input),
    profilePartition: OPENKALS_BROWSER_PROFILE_PARTITION,
    registerAttachedBrowser: (input: AttachedBrowserRegistration) =>
      ipcRenderer.invoke("openkals:browser:register-attached", input),
    unregisterWorkspaceBrowser: (browserId: string) =>
      ipcRenderer.invoke("openkals:browser:unregister-workspace-browser", browserId),
    setWorkspaceActiveBrowser: (input: { workspaceId: string; browserId: string | null }) =>
      ipcRenderer.invoke("openkals:browser:set-workspace-active-browser", input),
    focus: (browserId: string) => ipcRenderer.invoke("openkals:browser:focus", browserId),
    openDevTools: (browserId: string) =>
      ipcRenderer.invoke("openkals:browser:open-devtools", browserId),
    clearProfile: (legacyBrowserIds: string[]) =>
      ipcRenderer.invoke("openkals:browser:clear-profile", legacyBrowserIds),
    executeAutomationCommand: (request: Record<string, unknown>) =>
      ipcRenderer.invoke("openkals:browser:execute-automation-command", request),
    captureElement: (
      browserId: string,
      rect: { x: number; y: number; width: number; height: number },
    ) => ipcRenderer.invoke("openkals:browser:capture-element", browserId, rect),
    copyElement: (payload: { text?: string; imageDataUrl?: string }) =>
      ipcRenderer.invoke("openkals:browser:copy-element", payload),
  },
});
