import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { getIsElectron } from "@/constants/platform";

export async function captureDesktopEvent(event: {
  name: string;
  properties?: Record<string, unknown>;
}): Promise<void> {
  if (!getIsElectron()) return;
  try {
    await invokeDesktopCommand("capture_desktop_event", event);
  } catch {
    // Analytics must never break the app.
  }
}
