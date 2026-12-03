import path from "node:path";

// This is the directory Electron used before distributions were selectable. Keep it stable so
// changing the visible product name never forks profiles, cookies, settings, or updater state.
export const DESKTOP_USER_DATA_DIRECTORY = "open-Factory";

export function resolveDefaultDesktopUserDataPath(appDataPath: string): string {
  return path.join(appDataPath, DESKTOP_USER_DATA_DIRECTORY);
}
