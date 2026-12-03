import {
  parseInstallationAnalyticsEvent,
  type InstallationAnalytics,
} from "./installation-analytics.js";
import type { DesktopCommandHandler } from "../settings/desktop-settings-commands.js";

export function createDesktopAnalyticsCommandHandlers(input: {
  analytics: InstallationAnalytics;
}): Record<string, DesktopCommandHandler> {
  return {
    capture_desktop_event: async (args) => {
      const event = parseInstallationAnalyticsEvent(args);
      if (!event) return { ok: false };
      await input.analytics.capture(event);
      return { ok: true };
    },
  };
}
