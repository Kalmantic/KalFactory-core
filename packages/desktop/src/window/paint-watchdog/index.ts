import { type BrowserWindow } from "electron";

export const BLANK_RENDERER_HELP_ID = "openkals-blank-renderer-help";

// First paint of the packaged renderer can take several seconds. After this
// grace the window is blank if React never mounted into #root.
export const RENDERER_PAINT_GRACE_MS = 8_000;
const MAX_AUTO_RELOADS = 1;

export const RENDERER_PAINT_PROBE_SOURCE = `(() => {
  const help = document.getElementById(${JSON.stringify(BLANK_RENDERER_HELP_ID)});
  const root = document.getElementById("root");
  const painted = Boolean(root && root.childElementCount > 0);
  if (painted && help) {
    help.remove();
  }
  return {
    painted,
    help: Boolean(help) && !painted,
    visibilityState: document.visibilityState,
  };
})()`;

export const BLANK_RENDERER_HELP_SOURCE = `(() => {
  if (document.getElementById(${JSON.stringify(BLANK_RENDERER_HELP_ID)})) {
    return;
  }
  const root = document.getElementById("root");
  if (root && root.childElementCount > 0) {
    return;
  }
  const help = document.createElement("div");
  help.id = ${JSON.stringify(BLANK_RENDERER_HELP_ID)};
  help.setAttribute("role", "alert");
  help.style.cssText = [
    "position:fixed",
    "inset:0",
    "z-index:2147483647",
    "display:flex",
    "flex-direction:column",
    "align-items:center",
    "justify-content:center",
    "gap:16px",
    "padding:24px",
    "background:#F9F8F6",
    "color:#1b1b1b",
    "font:16px/1.4 -apple-system, BlinkMacSystemFont, Helvetica, sans-serif",
    "text-align:center",
  ].join(";");
  const title = document.createElement("p");
  title.textContent = "The window did not finish loading.";
  const button = document.createElement("button");
  button.id = "openkals-blank-renderer-reload";
  button.textContent = "Reload";
  button.style.cssText =
    "font:16px/1.4 inherit;padding:8px 16px;border-radius:8px;border:0;background:#1b1b1b;color:#fff;cursor:pointer";
  button.addEventListener("click", () => location.reload());
  const hint = document.createElement("p");
  hint.textContent = "You can also choose View → Reload (⌘R).";
  hint.style.cssText = "color:#5c5c5c;margin:0";
  help.append(title, button, hint);
  document.body.append(help);
  if (root) {
    const observer = new MutationObserver(() => {
      if (root.childElementCount > 0) {
        help.remove();
        observer.disconnect();
      }
    });
    observer.observe(root, { childList: true });
  }
})()`;

export interface PaintProbe {
  painted?: unknown;
  help?: unknown;
  visibilityState?: unknown;
}

export interface BlankRendererWatchState {
  painted: boolean;
  autoReloads: number;
  helpShown: boolean;
}

export type BlankRendererAction = "none" | "reload" | "help";

export function nextBlankRendererAction(input: BlankRendererWatchState): BlankRendererAction {
  if (input.painted) {
    return "none";
  }
  if (input.autoReloads < MAX_AUTO_RELOADS) {
    return "reload";
  }
  if (!input.helpShown) {
    return "help";
  }
  return "none";
}

export function rendererHasPainted(probe: PaintProbe | null | undefined): boolean {
  return probe?.painted === true;
}

export interface PaintWatchdogClock {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

const systemClock: PaintWatchdogClock = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timer) => clearTimeout(timer),
};

export function setupRendererPaintWatchdog(
  win: BrowserWindow,
  clock: PaintWatchdogClock = systemClock,
): void {
  // Electron can invalidate the BrowserWindow.webContents getter before "closed" fires.
  const contents = win.webContents;
  let autoReloads = 0;
  let helpShown = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const isUnavailable = () => disposed || win.isDestroyed() || contents.isDestroyed();

  const clearTimer = () => {
    if (timer !== null) {
      clock.clearTimeout(timer);
      timer = null;
    }
  };

  const probePaint = async () => {
    if (isUnavailable()) {
      return;
    }
    if (contents.isLoadingMainFrame()) {
      return;
    }
    let result: PaintProbe | null = null;
    try {
      result = await contents.executeJavaScript(RENDERER_PAINT_PROBE_SOURCE);
    } catch {
      return;
    }
    if (isUnavailable()) {
      return;
    }
    if (result?.visibilityState !== "visible") {
      return;
    }
    if (rendererHasPainted(result)) {
      autoReloads = 0;
      helpShown = false;
      return;
    }
    const action = nextBlankRendererAction({
      painted: false,
      autoReloads,
      helpShown,
    });
    if (action === "reload") {
      autoReloads += 1;
      console.warn(
        "[paint-watchdog] Desktop window never painted after load; reloading the renderer",
      );
      contents.reload();
      return;
    }
    if (action === "help") {
      helpShown = true;
      console.warn(
        "[paint-watchdog] Desktop window still blank after reload; showing Reload so the user does not have to know ⌘R",
      );
      try {
        await contents.executeJavaScript(BLANK_RENDERER_HELP_SOURCE);
      } catch {
        return;
      }
    }
  };

  const scheduleProbe = () => {
    if (isUnavailable()) {
      return;
    }
    clearTimer();
    timer = clock.setTimeout(() => {
      timer = null;
      void probePaint();
    }, RENDERER_PAINT_GRACE_MS);
  };

  contents.on("did-finish-load", scheduleProbe);
  const handleFailLoad = (
    _event: unknown,
    _errorCode: number,
    _errorDescription: string,
    _validatedURL: string,
    isMainFrame: boolean,
  ) => {
    if (isMainFrame) {
      scheduleProbe();
    }
  };
  contents.on("did-fail-load", handleFailLoad);
  win.once("closed", () => {
    disposed = true;
    clearTimer();
    contents.removeListener("did-finish-load", scheduleProbe);
    contents.removeListener("did-fail-load", handleFailLoad);
  });
}
