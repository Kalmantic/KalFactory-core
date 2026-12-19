import { Menu, Tray, clipboard, nativeImage, shell } from "electron";

import { runningStudioApps } from "./apps.js";

let tray: Tray | null = null;

function menu() {
  const apps = runningStudioApps();
  const items = apps.map((app) => ({
    label: `${app.name}  ${app.url}`,
    submenu: [
      { label: "Open", click: () => void shell.openExternal(app.url) },
      { label: "Copy URL", click: () => clipboard.writeText(app.url) },
    ],
  }));
  return Menu.buildFromTemplate([
    { label: "KalFactory R Edition", enabled: false },
    { type: "separator" },
    ...(items.length > 0 ? items : [{ label: "No apps running", enabled: false }]),
  ]);
}

/** Menu bar list of apps that are still serving. */
export function showStudioTray(iconPath: string | null): void {
  if (tray) {
    tray.setContextMenu(menu());
    return;
  }
  const image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(
    image.isEmpty() ? nativeImage.createEmpty() : image.resize({ width: 16, height: 16 }),
  );
  tray.setToolTip("KalFactory R Edition");
  tray.setContextMenu(menu());
}

export function refreshStudioTray(): void {
  tray?.setContextMenu(menu());
}
